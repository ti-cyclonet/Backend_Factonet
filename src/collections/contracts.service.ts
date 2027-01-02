import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, LessThanOrEqual, Repository } from 'typeorm';
import { AccCompany } from '../accounting/entities';
import { AccountingService, Scope } from '../accounting/accounting.service';
import { PlanLimits, PlanService } from '../accounting/plan.service';
import { CollectionsService } from './collections.service';
import { ColContract, ContractStatus } from './entities';
import { chargeDate, isDate, monthLabel, todayCo } from './rules';

export interface ContractInput { customerId: string; concept: string; amount: number; everyMonths?: number; firstDate?: string; endDate?: string | null; termDays?: number | null }

const FREQUENCIES = [1, 2, 3, 6, 12];
const EVERY_MS = 60 * 60_000;

/**
 * Contratos de las empresas con sus clientes: generan el cobro de cada periodo.
 * Corre cada hora (COLLECTIONS_AUTO=false lo apaga) y al crear o reanudar uno.
 */
@Injectable()
export class ContractsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContractsService.name);
  private timers: ReturnType<typeof setTimeout>[] = [];
  private running = false;

  constructor(
    @InjectRepository(ColContract) private readonly contracts: Repository<ColContract>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly collections: CollectionsService,
    private readonly acc: AccountingService,
    private readonly plans: PlanService,
  ) {}

  onModuleInit(): void {
    if (process.env.COLLECTIONS_AUTO === 'false' || process.env.NODE_ENV === 'test') return;
    const run = () => this.generateDue().catch((e) => this.logger.error(`Cobros de contratos: ${e.message}`));
    this.timers = [setTimeout(run, 60_000), setInterval(run, EVERY_MS)];
  }

  onModuleDestroy(): void { this.timers.forEach((t) => clearTimeout(t)); }

  async list(scope: Scope) {
    const c = await this.acc.company(scope);
    return this.dataSource.query(
      `SELECT k.id, k.number, k."customerId", u.name AS "customerName", k.concept, k.amount::float AS amount, k."everyMonths", k."firstDate"::text AS "firstDate",
              k."endDate"::text AS "endDate", k."termDays", k.status, k."nextDate"::text AS "nextDate", k."blockedReason",
              COUNT(r.id) FILTER (WHERE r.status <> 'ANULADA')::int AS charges, COALESCE(SUM(r.balance), 0)::float AS balance
         FROM col_contracts k
         JOIN col_customers u ON u.id = k."customerId"
         LEFT JOIN col_receivables r ON r."contractId" = k.id
        WHERE k."companyId" = $1
        GROUP BY k.id, u.name
        ORDER BY (k.status = 'TERMINADO'), k."nextDate" NULLS LAST, k.number DESC`,
      [c.id],
    );
  }

  private data(b: ContractInput) {
    const concept = String(b.concept ?? '').trim().slice(0, 250);
    if (!concept) throw new BadRequestException('Escribe el concepto del contrato.');
    if (b.endDate && !isDate(b.endDate)) throw new BadRequestException('Fecha de terminación no válida.');
    const own = b.termDays !== undefined && b.termDays !== null && String(b.termDays) !== '';
    return { concept, amount: this.collections.amount(b.amount, 'El valor del contrato'), endDate: b.endDate || null, termDays: own ? this.collections.days(b.termDays, 'El plazo del contrato') : null };
  }

  async create(b: ContractInput, user: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const data = this.data(b);
    const everyMonths = Number(b.everyMonths ?? 1);
    if (!FREQUENCIES.includes(everyMonths)) throw new BadRequestException('Elige cada cuánto se cobra.');
    const firstDate = b.firstDate || todayCo();
    if (!isDate(firstDate)) throw new BadRequestException('Fecha del primer cobro no válida.');
    if (firstDate < todayCo()) throw new BadRequestException('El primer cobro no puede ser en el pasado: elige la próxima fecha de cobro.');
    if (data.endDate && data.endDate < firstDate) throw new BadRequestException('El contrato no puede terminar antes del primer cobro.');
    const limits = await this.plans.assertActive(scope.tenantId);
    const k = await this.dataSource.transaction(async (m) => {
      await this.collections.lock(m, c.id);
      const customer = await this.collections.customer(m, c.id, b.customerId);
      if (!customer.active) throw new BadRequestException(`${customer.name} está archivado: reactívalo para crearle un contrato.`);
      const [{ next }] = await m.query('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM col_contracts WHERE "companyId" = $1', [c.id]);
      return m.save(ColContract, m.create(ColContract, { ...data, companyId: c.id, customerId: customer.id, number: Number(next), everyMonths, firstDate, nextDate: firstDate, status: 'ACTIVO', createdBy: user }));
    });
    return this.generate(k.id, c.id, limits);
  }

  /** Cambia lo que aplica a los cobros siguientes; los ya generados no se tocan. */
  async update(id: string, b: ContractInput, scope: Scope) {
    const c = await this.acc.company(scope);
    const data = this.data(b);
    const limits = await this.plans.assertActive(scope.tenantId);
    await this.dataSource.transaction(async (m) => {
      const k = await this.locked(m, c.id, id);
      if (k.status === 'TERMINADO') throw new BadRequestException('El contrato ya terminó: crea uno nuevo.');
      if (data.endDate && data.endDate < k.firstDate) throw new BadRequestException('El contrato no puede terminar antes del primer cobro.');
      Object.assign(k, data);
      if (!k.nextDate) {
        // Prórroga: sigue después del último cobro generado
        const [{ last }] = await m.query('SELECT MAX("contractDate")::text AS last FROM col_receivables WHERE "contractId" = $1', [k.id]);
        k.nextDate = chargeDate(k.firstDate, k.everyMonths, (d) => d > (last || '') && d >= todayCo());
      }
      this.settle(k);
      await m.save(ColContract, k);
    });
    return this.generate(id, c.id, limits);
  }

  async setStatus(id: string, status: ContractStatus, scope: Scope) {
    const c = await this.acc.company(scope);
    const limits = await this.plans.assertActive(scope.tenantId);
    await this.dataSource.transaction(async (m) => {
      const k = await this.locked(m, c.id, id);
      if (k.status === 'TERMINADO') throw new BadRequestException('El contrato ya terminó: crea uno nuevo.');
      if (k.status === status) return;
      // Lo que estuvo en pausa no se cobra: sigue en la próxima fecha
      if (status === 'ACTIVO' && k.nextDate && k.nextDate < todayCo()) k.nextDate = chargeDate(k.firstDate, k.everyMonths, (d) => d >= todayCo());
      if (status === 'TERMINADO') k.nextDate = null;
      Object.assign(k, { status, blockedReason: null });
      this.settle(k);
      await m.save(ColContract, k);
    });
    return this.generate(id, c.id, limits);
  }

  /**
   * Fecha de terminación: después de ella no hay más cobros, pero el contrato
   * sigue vigente (y se puede prorrogar) hasta que esa fecha pasa.
   */
  private settle(k: ColContract) {
    if (!k.endDate) return;
    if (k.nextDate && k.nextDate > k.endDate) Object.assign(k, { nextDate: null, blockedReason: null });
    if (!k.nextDate && k.endDate < todayCo()) k.status = 'TERMINADO';
  }

  private async locked(m: EntityManager, companyId: string, id: string) {
    await this.collections.lock(m, companyId);
    const k = await m.findOne(ColContract, { where: { id, companyId } });
    if (!k) throw new NotFoundException('Contrato no encontrado.');
    return k;
  }

  /** Cobros pendientes por generar de todas las empresas. Un contrato con problemas no detiene a los demás. */
  async generateDue(): Promise<{ generated: number; blocked: number }> {
    if (this.running) return { generated: 0, blocked: 0 };
    this.running = true;
    let generated = 0, blocked = 0;
    try {
      await this.dataSource.query(`UPDATE col_contracts SET status = 'TERMINADO' WHERE status <> 'TERMINADO' AND "nextDate" IS NULL AND "endDate" < $1`, [todayCo()]);
      const due = await this.contracts.find({ where: { status: 'ACTIVO', nextDate: LessThanOrEqual(todayCo()) }, order: { nextDate: 'ASC', number: 'ASC' } });
      const companies = new Map<string, PlanLimits>();
      for (const k of due) {
        try {
          if (!companies.has(k.companyId)) {
            const { tenantId } = await this.dataSource.manager.findOneOrFail(AccCompany, { where: { id: k.companyId } });
            companies.set(k.companyId, await this.plans.limits(tenantId));
          }
          const limits = companies.get(k.companyId)!;
          // Sin plan, o sin poder confirmarlo, no se cobra a nombre de la empresa; se reintenta en la próxima vuelta
          if (limits.unverified || !limits.active) { blocked++; continue; }
          const r = await this.generate(k.id, k.companyId, limits);
          generated += r.generated;
          if (r.blockedReason) blocked++;
        } catch (e: any) {
          blocked++;
          this.logger.error(`Contrato ${k.number} de la empresa ${k.companyId}: ${e.message}`);
        }
      }
    } finally {
      this.running = false;
    }
    if (generated || blocked) this.logger.log(`Contratos: ${generated} cobro(s) generado(s), ${blocked} contrato(s) sin generar`);
    return { generated, blocked };
  }

  /** Genera los cobros que ya tocan de un contrato, uno por periodo. */
  private async generate(id: string, companyId: string, limits: PlanLimits): Promise<ColContract & { generated: number }> {
    return this.dataSource.transaction(async (m) => {
      const k = await this.locked(m, companyId, id);
      const today = todayCo();
      let generated = 0;
      while (k.status === 'ACTIVO' && k.nextDate && k.nextDate <= today) {
        const date = k.nextDate;
        try {
          await this.collections.insertReceivable(m, companyId, limits, {
            customerId: k.customerId, concept: `${k.concept} · ${monthLabel(date)}`, amount: k.amount, issueDate: date, createdBy: `Contrato ${k.number}`,
            // Si se generó tarde, el plazo corre desde hoy: el cliente no nace vencido ni con mora
            termDays: k.termDays, termFrom: today, contractId: k.id, contractDate: date,
          });
        } catch (e: any) {
          // Cupo agotado o cliente archivado: se avisa y se reintenta. Lo demás es un error de verdad
          if (!(e instanceof ForbiddenException) && !(e instanceof BadRequestException)) throw e;
          k.blockedReason = String(e.message).slice(0, 300);
          break;
        }
        generated++;
        k.blockedReason = null;
        k.nextDate = chargeDate(k.firstDate, k.everyMonths, (d) => d > date);
        this.settle(k);
      }
      return Object.assign(await m.save(ColContract, k), { generated });
    });
  }
}

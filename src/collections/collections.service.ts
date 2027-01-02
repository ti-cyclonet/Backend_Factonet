import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { AccCompany } from '../accounting/entities';
import { AccountingService, Scope } from '../accounting/accounting.service';
import { PlanLimits, PlanService } from '../accounting/plan.service';
import { ColContract, ColCustomer, ColPayment, ColReceivable, ColSettings, PAYMENT_METHODS, PaymentMethod } from './entities';
import { addDays, aging, applyPayment, daysBetween, interestPending, isDate, isOpen, r2, todayCo, undoPayment } from './rules';

export interface CustomerInput { idType?: string; idNumber: string; name: string; email?: string | null; phone?: string | null; termDays?: number | null }
export interface ReceivableInput { customerId: string; concept: string; amount: number; issueDate?: string; dueDate?: string; reference?: string | null }
export interface PaymentInput { amount: number; method: PaymentMethod; paymentDate?: string; reference?: string | null; notes?: string | null }

const MAX_AMOUNT = 99_999_999_999;
/** Tope de la tasa: evita errores de digitación. El máximo legal (usura) lo certifica la Superfinanciera cada mes. */
const MAX_RATE = 3;
const money = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`;
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null;

/** Cartera de cada empresa cliente de FactoNet: clientes, cobros y pagos recibidos. */
@Injectable()
export class CollectionsService {
  constructor(
    @InjectRepository(ColCustomer) private readonly customers: Repository<ColCustomer>,
    @InjectRepository(ColReceivable) private readonly receivables: Repository<ColReceivable>,
    @InjectRepository(ColPayment) private readonly payments: Repository<ColPayment>,
    @InjectRepository(ColSettings) private readonly settingsRepo: Repository<ColSettings>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly acc: AccountingService,
    private readonly plans: PlanService,
  ) {}

  /** Bloquea la empresa: cupo y consecutivo no se cruzan entre dos usuarios a la vez. */
  lock(m: EntityManager, companyId: string) {
    return m.findOneOrFail(AccCompany, { where: { id: companyId }, lock: { mode: 'pessimistic_write' } });
  }

  private assertQuota(limits: PlanLimits, max: number | null, used: number, code: string, what: string) {
    if (max === null || used < max) return;
    throw new ForbiddenException({ code, message: `Llegaste a ${max} ${what} de tu plan${limits.packageName ? ` ${limits.packageName}` : ''}. Cambia a un plan superior para seguir.` });
  }

  // ═══════════════════════ Configuración

  async settings(scope: Scope): Promise<ColSettings> {
    return this.settingsOf((await this.acc.company(scope)).id);
  }

  private async settingsOf(companyId: string, m: EntityManager = this.dataSource.manager): Promise<ColSettings> {
    return (await m.findOne(ColSettings, { where: { companyId } })) || m.create(ColSettings, { companyId, termDays: 30, lateInterestRate: 0, graceDays: 0 });
  }

  async updateSettings(b: { termDays?: number; lateInterestRate?: number; graceDays?: number }, scope: Scope) {
    const s = await this.settings(scope);
    const termDays = this.days(b.termDays ?? s.termDays, 'El plazo');
    const graceDays = this.days(b.graceDays ?? s.graceDays, 'Los días de gracia');
    const rate = Number(b.lateInterestRate ?? s.lateInterestRate);
    if (!(rate >= 0 && rate <= MAX_RATE)) throw new BadRequestException(`El interés de mora debe estar entre 0 % y ${MAX_RATE} % mensual.`);
    return this.settingsRepo.save(Object.assign(s, { termDays, graceDays, lateInterestRate: r2(rate) }));
  }

  days(v: unknown, label: string): number {
    const n = Number(v);
    if (v === '' || v === null || !Number.isInteger(n) || n < 0 || n > 365) throw new BadRequestException(`${label} debe ser un número de días entre 0 y 365.`);
    return n;
  }

  // ═══════════════════════ Clientes

  /** Clientes con lo que deben (capital) y lo que tienen vencido. */
  async listCustomers(scope: Scope) {
    const c = await this.acc.company(scope);
    const [rows, open] = await Promise.all([
      this.customers.find({ where: { companyId: c.id }, order: { active: 'DESC', name: 'ASC' } }),
      this.receivables.find({ where: { companyId: c.id, status: In(['PENDIENTE', 'PARCIAL']) }, select: ['customerId', 'balance', 'dueDate'] }),
    ]);
    const today = todayCo();
    const debt = new Map<string, { balance: number; overdue: number; open: number }>();
    for (const r of open) {
      const d = debt.get(r.customerId) || { balance: 0, overdue: 0, open: 0 };
      d.balance = r2(d.balance + r.balance);
      if (r.dueDate < today) d.overdue = r2(d.overdue + r.balance);
      d.open++;
      debt.set(r.customerId, d);
    }
    return rows.map((x) => ({ ...x, ...(debt.get(x.id) || { balance: 0, overdue: 0, open: 0 }) }));
  }

  private customerData(b: CustomerInput) {
    const idNumber = String(b?.idNumber || '').replace(/[^\dA-Za-z-]/g, '').slice(0, 30);
    const name = text(b?.name, 200);
    const email = text(b?.email, 255);
    if (!name || name.length < 3) throw new BadRequestException('Escribe el nombre del cliente.');
    if (idNumber.length < 3) throw new BadRequestException('Escribe el documento o NIT del cliente.');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo del cliente no es válido.');
    const idType = b.idType || '13';
    if (!/^\d{2}$/.test(idType)) throw new BadRequestException('Tipo de documento no válido.');
    const own = b.termDays !== undefined && b.termDays !== null && String(b.termDays) !== '';
    return { idType, idNumber, name, email, phone: text(b.phone, 30), termDays: own ? this.days(b.termDays, 'El plazo del cliente') : null };
  }

  async createCustomer(b: CustomerInput, scope: Scope) {
    const c = await this.acc.company(scope);
    const data = this.customerData(b);
    const limits = await this.plans.assertActive(scope.tenantId);
    return this.dataSource.transaction(async (m) => {
      await this.lock(m, c.id);
      await this.assertNewId(m, c.id, data.idNumber);
      await this.assertCustomerQuota(m, c.id, limits);
      return m.save(ColCustomer, m.create(ColCustomer, { ...data, companyId: c.id, active: true }));
    });
  }

  async updateCustomer(id: string, b: CustomerInput, scope: Scope) {
    const c = await this.acc.company(scope);
    const x = await this.customer(this.dataSource.manager, c.id, id);
    const data = this.customerData(b);
    if (data.idNumber !== x.idNumber) await this.assertNewId(this.dataSource.manager, c.id, data.idNumber);
    return this.customers.save(Object.assign(x, data));
  }

  async setCustomerActive(id: string, active: boolean, scope: Scope) {
    const c = await this.acc.company(scope);
    const limits = active ? await this.plans.assertActive(scope.tenantId) : null;
    return this.dataSource.transaction(async (m) => {
      await this.lock(m, c.id);
      const x = await this.customer(m, c.id, id);
      if (x.active === active) return x;
      if (limits) await this.assertCustomerQuota(m, c.id, limits);
      else if (await m.count(ColReceivable, { where: { companyId: c.id, customerId: id, status: In(['PENDIENTE', 'PARCIAL']) } })) {
        throw new BadRequestException(`${x.name} tiene cobros abiertos: regístrales el pago o anúlalos antes de archivarlo.`);
      } else if (await m.count(ColContract, { where: { companyId: c.id, customerId: id, status: In(['ACTIVO', 'PAUSADO']) } })) {
        throw new BadRequestException(`${x.name} tiene un contrato vigente: termínalo antes de archivarlo.`);
      }
      x.active = active;
      return m.save(ColCustomer, x);
    });
  }

  private async assertNewId(m: EntityManager, companyId: string, idNumber: string) {
    const dup = await m.findOne(ColCustomer, { where: { companyId, idNumber } });
    if (dup) throw new BadRequestException(`Ya tienes un cliente con ese documento: ${dup.name}${dup.active ? '' : ' (archivado)'}.`);
  }

  private async assertCustomerQuota(m: EntityManager, companyId: string, limits: PlanLimits) {
    if (limits.customers === null) return;
    this.assertQuota(limits, limits.customers, await m.count(ColCustomer, { where: { companyId, active: true } }), 'LIMITE_CLIENTES', 'clientes activos');
  }

  async customer(m: EntityManager, companyId: string, id: string) {
    const x = await m.findOne(ColCustomer, { where: { id, companyId } });
    if (!x) throw new NotFoundException('Cliente no encontrado.');
    return x;
  }

  // ═══════════════════════ Cobros

  private view(r: ColReceivable, s: ColSettings, customerName: string, today = todayCo()) {
    const interest = interestPending(r, s, today);
    return { ...r, customerName, interest, totalDue: r2(r.balance + interest), daysToDue: isOpen(r.status) ? daysBetween(today, r.dueDate) : null };
  }

  /** ABIERTOS (por defecto, el más vencido primero), VENCIDOS, PAGADA o ANULADA. */
  async listReceivables(f: { status?: string; customerId?: string; contractId?: string; q?: string }, scope: Scope) {
    const c = await this.acc.company(scope);
    const status = f.status || 'ABIERTOS';
    const qb = this.receivables.createQueryBuilder('r').innerJoin(ColCustomer, 'k', 'k.id = r.customerId').addSelect('k.name', 'customer_name').where('r.companyId = :c', { c: c.id });
    if (status === 'ABIERTOS' || status === 'VENCIDOS') qb.andWhere(`r.status IN ('PENDIENTE', 'PARCIAL')`);
    else if (status === 'PAGADA' || status === 'ANULADA') qb.andWhere('r.status = :status', { status });
    else if (status !== 'TODOS') throw new BadRequestException('Estado no válido.');
    if (status === 'VENCIDOS') qb.andWhere('r.dueDate < :today', { today: todayCo() });
    if (f.customerId) qb.andWhere('r.customerId = :k', { k: f.customerId });
    if (f.contractId) qb.andWhere('r.contractId = :contract', { contract: f.contractId });
    const q = text(f.q, 100);
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      qb.andWhere('(k.name ILIKE :like OR r.concept ILIKE :like OR r.reference ILIKE :like OR r.number::text = :num)', { like, num: q.replace(/^CC-?/i, '') });
    }
    const open = status === 'ABIERTOS' || status === 'VENCIDOS';
    const { entities, raw } = await qb.orderBy(open ? 'r.dueDate' : 'r.number', open ? 'ASC' : 'DESC').addOrderBy('r.number', 'DESC').take(500).getRawAndEntities();
    const s = await this.settingsOf(c.id);
    return entities.map((r, i) => this.view(r, s, raw[i].customer_name));
  }

  async getReceivable(id: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const r = await this.receivables.findOne({ where: { id, companyId: c.id } });
    if (!r) throw new NotFoundException('Cobro no encontrado.');
    const [k, s, payments] = await Promise.all([
      this.customer(this.dataSource.manager, c.id, r.customerId), this.settingsOf(c.id),
      this.payments.find({ where: { receivableId: r.id }, order: { seq: 'DESC' } }),
    ]);
    return { ...this.view(r, s, k.name), customer: k, payments };
  }

  async createReceivable(b: ReceivableInput, user: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const concept = text(b?.concept, 300);
    const amount = this.amount(b?.amount, 'El valor del cobro');
    if (!concept) throw new BadRequestException('Escribe el concepto del cobro.');
    const issueDate = b.issueDate || todayCo();
    if (!isDate(issueDate)) throw new BadRequestException('Fecha del cobro no válida.');
    if (b.dueDate && !isDate(b.dueDate)) throw new BadRequestException('Fecha de vencimiento no válida.');
    if (issueDate > todayCo()) throw new BadRequestException('La fecha del cobro no puede ser futura.');
    if (b.dueDate && b.dueDate < issueDate) throw new BadRequestException('El vencimiento no puede ser anterior a la fecha del cobro.');
    const limits = await this.plans.assertActive(scope.tenantId);
    return this.dataSource.transaction(async (m) => {
      await this.lock(m, c.id);
      const { r, s, k } = await this.insertReceivable(m, c.id, limits, { customerId: b.customerId, concept, reference: text(b.reference, 60), amount, issueDate, dueDate: b.dueDate, createdBy: user });
      return this.view(r, s, k.name);
    });
  }

  /**
   * Inserta un cobro con cupo, consecutivo y vencimiento. La empresa ya debe
   * estar bloqueada (lock). Lo usan el registro a mano y los contratos.
   */
  async insertReceivable(m: EntityManager, companyId: string, limits: PlanLimits, b: {
    customerId: string; concept: string; amount: number; issueDate: string; createdBy: string; reference?: string | null;
    dueDate?: string; termDays?: number | null; termFrom?: string; contractId?: string; contractDate?: string;
  }) {
    const k = await this.customer(m, companyId, b.customerId);
    if (!k.active) throw new BadRequestException(`${k.name} está archivado: reactívalo para cobrarle.`);
    if (limits.charges !== null) this.assertQuota(limits, limits.charges, await this.plans.chargesThisMonth(companyId, m), 'LIMITE_COBROS', 'cobros este mes, el cupo');
    const s = await this.settingsOf(companyId, m);
    const [{ next }] = await m.query('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM col_receivables WHERE "companyId" = $1', [companyId]);
    const r = await m.save(ColReceivable, m.create(ColReceivable, {
      companyId, customerId: k.id, number: Number(next), concept: b.concept, reference: b.reference || null, issueDate: b.issueDate,
      dueDate: b.dueDate || addDays(b.termFrom || b.issueDate, b.termDays ?? k.termDays ?? s.termDays), amount: b.amount, balance: b.amount, paidAmount: 0,
      interestAccrued: 0, interestPaid: 0, interestCalcDate: null, status: 'PENDIENTE', createdBy: b.createdBy,
      contractId: b.contractId || null, contractDate: b.contractDate || null,
    }));
    return { r, s, k };
  }

  async voidReceivable(id: string, reason: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const why = text(reason, 300);
    if (!why) throw new BadRequestException('Escribe el motivo de la anulación.');
    return this.dataSource.transaction(async (m) => {
      const r = await this.lockReceivable(m, c.id, id);
      if (!isOpen(r.status)) throw new BadRequestException('El cobro ya no está abierto.');
      if (r.paidAmount > 0 || r.interestPaid > 0) throw new BadRequestException('El cobro ya tiene pagos: anula primero los pagos.');
      return m.save(ColReceivable, Object.assign(r, { status: 'ANULADA', balance: 0, voidReason: why }));
    });
  }

  private async lockReceivable(m: EntityManager, companyId: string, id: string) {
    const r = await m.findOne(ColReceivable, { where: { id, companyId }, lock: { mode: 'pessimistic_write' } });
    if (!r) throw new NotFoundException('Cobro no encontrado.');
    return r;
  }

  amount(v: unknown, label: string): number {
    const n = r2(Number(v));
    if (!(n > 0) || n > MAX_AMOUNT) throw new BadRequestException(`${label} debe ser mayor que cero.`);
    return n;
  }

  // ═══════════════════════ Pagos

  async registerPayment(id: string, b: PaymentInput, user: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const amount = this.amount(b?.amount, 'El valor del pago');
    if (!PAYMENT_METHODS.includes(b.method)) throw new BadRequestException('Elige el medio de pago.');
    const date = b.paymentDate || todayCo();
    if (!isDate(date)) throw new BadRequestException('Fecha del pago no válida.');
    if (date > todayCo()) throw new BadRequestException('La fecha del pago no puede ser futura.');
    await this.dataSource.transaction(async (m) => {
      const r = await this.lockReceivable(m, c.id, id);
      if (!isOpen(r.status)) throw new BadRequestException(r.status === 'PAGADA' ? 'El cobro ya está pagado.' : 'El cobro está anulado.');
      if (date < r.issueDate) throw new BadRequestException(`El pago no puede ser anterior al cobro (${r.issueDate}).`);
      // Antes del último pago no: la mora ya se liquidó hasta esa fecha y se cobraría dos veces
      if (r.interestCalcDate && date < r.interestCalcDate) throw new BadRequestException(`El pago no puede ser anterior al último registrado (${r.interestCalcDate}).`);
      const res = applyPayment(r, await this.settingsOf(c.id, m), amount, date);
      if ('error' in res) throw new BadRequestException(`El pago (${money(amount)}) supera lo que debe a esa fecha (${money(res.due)}).`);
      const last = await m.findOne(ColPayment, { where: { receivableId: r.id }, order: { seq: 'DESC' } });
      await m.save(ColPayment, m.create(ColPayment, {
        companyId: c.id, receivableId: r.id, seq: (last?.seq || 0) + 1, amount, interestPortion: res.interestPortion, capitalPortion: res.capitalPortion,
        method: b.method, reference: text(b.reference, 100), notes: text(b.notes, 300), paymentDate: date, createdBy: user,
        prevInterestAccrued: r.interestAccrued, prevInterestCalcDate: r.interestCalcDate,
      }));
      await m.save(ColReceivable, Object.assign(r, res.next));
    });
    return this.getReceivable(id, scope);
  }

  /** Pago mal registrado: solo el último, para que la mora de los siguientes no quede descuadrada. */
  async voidPayment(id: string, paymentId: string, reason: string, user: string, scope: Scope) {
    const c = await this.acc.company(scope);
    const why = text(reason, 300);
    if (!why) throw new BadRequestException('Escribe el motivo de la anulación.');
    await this.dataSource.transaction(async (m) => {
      const r = await this.lockReceivable(m, c.id, id);
      const last = await m.findOne(ColPayment, { where: { receivableId: r.id, voidedAt: IsNull() }, order: { seq: 'DESC' } });
      if (!last || last.id !== paymentId) throw new BadRequestException('Solo se puede anular el último pago registrado.');
      await m.save(ColReceivable, Object.assign(r, undoPayment(r, last)));
      await m.save(ColPayment, Object.assign(last, { voidedAt: new Date(), voidReason: why, voidedBy: user }));
    });
    return this.getReceivable(id, scope);
  }

  // ═══════════════════════ Resumen

  async summary(scope: Scope) {
    const c = await this.acc.company(scope);
    const today = todayCo();
    const [open, s, [paid]] = await Promise.all([
      this.receivables.find({ where: { companyId: c.id, status: In(['PENDIENTE', 'PARCIAL']) } }),
      this.settingsOf(c.id),
      this.dataSource.query('SELECT COALESCE(SUM(amount), 0) AS n FROM col_payments WHERE "companyId" = $1 AND "voidedAt" IS NULL AND "paymentDate" >= $2', [c.id, `${today.slice(0, 7)}-01`]),
    ]);
    const ages = aging(open, today);
    const total = r2(open.reduce((n, r) => n + r.balance, 0));
    return {
      total, overdue: r2(total - ages.current), interest: r2(open.reduce((n, r) => n + interestPending(r, s, today), 0)),
      collectedThisMonth: Number(paid.n), openCount: open.length, overdueCount: open.filter((r) => r.dueDate < today).length, aging: ages,
    };
  }
}

import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable, Param, ParseUUIDPipe, Post, Put, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AccountingService, Scope } from '../accounting/accounting.service';
import { PlanService } from '../accounting/plan.service';
import { ContractInput, ContractsService } from './contracts.service';
import { CollectionsService, CustomerInput, PaymentInput, ReceivableInput } from './collections.service';

/**
 * Cobranza: la empresa que contrató FactoNet y su contador (solo consulta).
 * CycloNet no la usa: cobra a sus clientes con las facturas de Authoriza.
 */
@Injectable()
export class CollectionsAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const { rol, tenantId } = req.user || {};
    if (!['empresaFactonet', 'contadorFactonet'].includes(rol)) throw new ForbiddenException('No tienes acceso a la cobranza de FactoNet.');
    if (!tenantId) throw new ForbiddenException('Tu sesión no tiene una empresa asociada.');
    if (rol === 'contadorFactonet' && req.method !== 'GET') throw new ForbiddenException('El contador consulta la cobranza; los cambios los hace la empresa.');
    return true;
  }
}

@Controller('collections')
@UseGuards(JwtAuthGuard, CollectionsAccessGuard)
export class CollectionsController {
  constructor(private readonly service: CollectionsService, private readonly plans: PlanService, private readonly acc: AccountingService, private readonly contracts: ContractsService) {}

  private tenant(req: any): Scope { return { tenantId: String(req.user.tenantId) }; }

  /** Empresa de la sesión, con su plan activo. */
  private async scope(req: any): Promise<Scope> {
    const s = this.tenant(req);
    await this.plans.assertActive(s.tenantId);
    return s;
  }

  private user(req: any): string { return req.user?.email || req.user?.username || 'usuario'; }

  @Get('status')
  async status(@Request() req: any) {
    const s = this.tenant(req);
    const l = await this.plans.limits(s.tenantId);
    const plan = { active: l.active, packageName: l.packageName, limits: { customers: l.customers, charges: l.charges } };
    const base = { enabled: true, canEdit: req.user.rol === 'empresaFactonet' };
    if (!(await this.acc.hasCompany(s))) return { ...base, needsSetup: true, plan };
    const c = await this.acc.company(s);
    const { customers, charges } = await this.plans.usage(c.id);
    return { ...base, needsSetup: false, company: { name: c.name, nit: c.nit }, plan: { ...plan, usage: { customers, charges } } };
  }

  @Get('summary') async summary(@Request() req: any) { return this.service.summary(await this.scope(req)); }
  @Get('settings') async settings(@Request() req: any) { return this.service.settings(await this.scope(req)); }
  @Put('settings') async updateSettings(@Body() b: any, @Request() req: any) { return this.service.updateSettings(b || {}, await this.scope(req)); }

  @Get('customers') async customers(@Request() req: any) { return this.service.listCustomers(await this.scope(req)); }
  @Post('customers') async createCustomer(@Body() b: CustomerInput, @Request() req: any) { return this.service.createCustomer(b, await this.scope(req)); }
  @Put('customers/:id') async updateCustomer(@Param('id', ParseUUIDPipe) id: string, @Body() b: CustomerInput, @Request() req: any) { return this.service.updateCustomer(id, b, await this.scope(req)); }
  @Post('customers/:id/archive') async archive(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.service.setCustomerActive(id, false, await this.scope(req)); }
  @Post('customers/:id/restore') async restore(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.service.setCustomerActive(id, true, await this.scope(req)); }

  @Get('contracts') async listContracts(@Request() req: any) { return this.contracts.list(await this.scope(req)); }
  @Post('contracts')
  async createContract(@Body() b: ContractInput, @Request() req: any) {
    await this.customerId(b?.customerId);
    return this.contracts.create(b, this.user(req), await this.scope(req));
  }
  @Put('contracts/:id') async updateContract(@Param('id', ParseUUIDPipe) id: string, @Body() b: ContractInput, @Request() req: any) { return this.contracts.update(id, b || ({} as any), await this.scope(req)); }
  @Post('contracts/:id/pause') async pause(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.contracts.setStatus(id, 'PAUSADO', await this.scope(req)); }
  @Post('contracts/:id/resume') async resume(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.contracts.setStatus(id, 'ACTIVO', await this.scope(req)); }
  @Post('contracts/:id/finish') async finish(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.contracts.setStatus(id, 'TERMINADO', await this.scope(req)); }

  private customerId(id: unknown) {
    return new ParseUUIDPipe({ exceptionFactory: () => new BadRequestException('Elige el cliente.') }).transform(id as string, { type: 'body' });
  }

  @Get('receivables')
  async receivables(@Query('status') status: string, @Query('q') q: string, @Query('customerId', new ParseUUIDPipe({ optional: true })) customerId: string, @Query('contractId', new ParseUUIDPipe({ optional: true })) contractId: string, @Request() req: any) {
    return this.service.listReceivables({ status, q, customerId, contractId }, await this.scope(req));
  }
  @Get('receivables/:id') async receivable(@Param('id', ParseUUIDPipe) id: string, @Request() req: any) { return this.service.getReceivable(id, await this.scope(req)); }

  @Post('receivables')
  async create(@Body() b: ReceivableInput, @Request() req: any) {
    await this.customerId(b?.customerId);
    return this.service.createReceivable(b, this.user(req), await this.scope(req));
  }

  @Post('receivables/:id/void') async void(@Param('id', ParseUUIDPipe) id: string, @Body() b: { reason: string }, @Request() req: any) { return this.service.voidReceivable(id, b?.reason, await this.scope(req)); }
  @Post('receivables/:id/payments') async pay(@Param('id', ParseUUIDPipe) id: string, @Body() b: PaymentInput, @Request() req: any) { return this.service.registerPayment(id, b, this.user(req), await this.scope(req)); }

  @Post('receivables/:id/payments/:paymentId/void')
  async voidPayment(@Param('id', ParseUUIDPipe) id: string, @Param('paymentId', ParseUUIDPipe) paymentId: string, @Body() b: { reason: string }, @Request() req: any) {
    return this.service.voidPayment(id, paymentId, b?.reason, this.user(req), await this.scope(req));
  }
}

/** Sin base de datos de FactoNet: la app arranca igual y la pantalla lo explica. */
@Controller('collections')
@UseGuards(JwtAuthGuard, CollectionsAccessGuard)
export class CollectionsUnavailableController {
  @Get('status')
  status() { return { enabled: false, message: 'La cobranza aún no está configurada en el servidor (base de datos de FactoNet).' }; }
}

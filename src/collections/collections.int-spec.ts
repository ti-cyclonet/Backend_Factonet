import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AccountingModule } from '../accounting/accounting.module';
import { AccountingService } from '../accounting/accounting.service';
import { addDays, todayCo } from './rules';

/**
 * Cobranza de empresas contra un Postgres real (no corre en la suite normal).
 * Uso: ACCOUNTING_TEST_DB=postgres://postgres:test@localhost:55432/factonet_test npx jest src/collections/collections.int-spec.ts --testRegex int-spec
 */
const url = process.env.ACCOUNTING_TEST_DB;
const d = url ? describe : describe.skip;

d('Cobranza de empresas · integración (Postgres)', () => {
  let app: INestApplication;
  const realFetch = global.fetch;
  const today = todayCo();
  const limits: Record<string, number> = { nClientesCobro: 2, nCobrosMes: 4 };

  /** Petición como un usuario: rol:tenant. */
  const as = (who: string) => {
    const r = request(app.getHttpServer());
    const h = { 'x-user': who };
    return { get: (p: string) => r.get(`/collections${p}`).set(h), post: (p: string, b: any = {}) => r.post(`/collections${p}`).set(h).send(b), put: (p: string, b: any) => r.put(`/collections${p}`).set(h).send(b) };
  };
  const A = () => as('empresaFactonet:tenant-a');
  const B = () => as('empresaFactonet:tenant-b');
  const cliente = (n: number, x: any = {}) => ({ idType: '31', idNumber: `90000000${n}`, name: `Cliente ${n}`, email: `c${n}@example.com`, ...x });

  beforeAll(async () => {
    const u = new URL(url!);
    const env = { FACTONET_DB_HOST: u.hostname, FACTONET_DB_PORT: u.port, FACTONET_DB_NAME: u.pathname.slice(1), FACTONET_DB_USER: u.username, FACTONET_DB_PASSWORD: u.password, FACTONET_DB_SSL: 'false' };
    Object.assign(process.env, env, { ACCOUNTING_AUTO_SYNC: 'false' });
    global.fetch = jest.fn(async (x: any) => {
      const t = /tenant\/(tenant-[ab])\/limits/.exec(String(x))?.[1];
      if (!t) return { ok: false, status: 404, json: async () => ({}) } as any;
      return { ok: true, status: 200, json: async () => ({ packageName: 'FACTONET INICIA', limits: t === 'tenant-a' ? Object.entries(limits).map(([variableName, maxValue]) => ({ variableName, maxValue, targetApplication: 'FactoNet', limitType: 'quantity' })) : [] }) } as any;
    }) as any;
    const mod = await Test.createTestingModule({ imports: [AccountingModule.register(env as any)] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: (c: any) => { const r = c.switchToHttp().getRequest(); const [rol, tenantId] = String(r.headers['x-user']).split(':'); r.user = { rol, tenantId, email: 'u@example.com' }; return true; } })
      .compile();
    app = mod.createNestApplication();
    await app.init();
    await app.get(require('typeorm').DataSource).query('TRUNCATE col_customers, col_receivables, col_payments, col_settings, acc_voucher_lines, acc_vouchers, acc_periods, acc_third_parties, acc_accounts, acc_companies CASCADE');
    const acc = app.get(AccountingService);
    await acc.setupCompany({ tenantId: 'tenant-a' }, { name: 'Empresa A', nit: '900111222-1' });
    await acc.setupCompany({ tenantId: 'tenant-b' }, { name: 'Empresa B', nit: '900333444-1' });
  });
  afterAll(async () => { global.fetch = realFetch; await app?.close(); });

  let c1: string, c2: string, cobro: string;

  it('quién entra: la empresa edita, el contador consulta y los demás no', async () => {
    await as('adminFactonet:').get('/status').expect(403);
    await as('adminInvoices:tenant-a').get('/customers').expect(403);
    await as('contadorFactonet:tenant-a').get('/customers').expect(200);
    await as('contadorFactonet:tenant-a').post('/customers', cliente(9)).expect(403);
    await as('empresaFactonet:tenant-sin-plan').get('/customers').expect(403);
  });

  it('clientes: valida, no repite documento y respeta el cupo (archivar libera uno)', async () => {
    await A().post('/customers', { name: 'X', idNumber: '1' }).expect(400);
    c1 = (await A().post('/customers', cliente(1, { termDays: 15 })).expect(201)).body.id;
    expect((await A().post('/customers', cliente(1)).expect(400)).body.message).toMatch(/Ya tienes un cliente/);
    c2 = (await A().post('/customers', cliente(2)).expect(201)).body.id;
    expect((await A().post('/customers', cliente(3)).expect(403)).body.code).toBe('LIMITE_CLIENTES');
    await A().post(`/customers/${c2}/archive`).expect(201);
    const c3 = (await A().post('/customers', cliente(3)).expect(201)).body.id;
    await A().post(`/customers/${c2}/restore`).expect(403);
    await A().post(`/customers/${c3}/archive`).expect(201);
    await A().post(`/customers/${c2}/restore`).expect(201);
  });

  it('cobros: vencimiento según el plazo del cliente, consecutivo y validaciones', async () => {
    await A().put('/settings', { termDays: 30, lateInterestRate: 1.5, graceDays: 0 }).expect(200);
    await A().put('/settings', { lateInterestRate: 15 }).expect(400);
    const r = (await A().post('/receivables', { customerId: c1, concept: 'Asesoría', amount: 300000 }).expect(201)).body;
    expect(r).toEqual(expect.objectContaining({ number: 1, dueDate: addDays(today, 15), balance: 300000, status: 'PENDIENTE', daysToDue: 15, customerName: 'Cliente 1' }));
    await A().post('/receivables', { customerId: c1, concept: 'x', amount: 0 }).expect(400);
    await A().post('/receivables', { customerId: 'no-uuid', concept: 'x', amount: 5 }).expect(400);
    await A().post('/receivables', { customerId: c1, concept: 'x', amount: 5, issueDate: today, dueDate: addDays(today, -1) }).expect(400);
    // Vencido hace 10 días
    const v = (await A().post('/receivables', { customerId: c2, concept: 'Mensualidad', amount: 300000, issueDate: addDays(today, -40), dueDate: addDays(today, -10) }).expect(201)).body;
    expect([v.number, v.interest, v.totalDue]).toEqual([2, 1500, 301500]);
    cobro = v.id;
  });

  it('pagos: mora primero, no de más, no antes del último; y se deshace el último', async () => {
    const P = `/receivables/${cobro}/payments`;
    expect((await A().post(P, { amount: 301501, method: 'EFECTIVO' }).expect(400)).body.message).toMatch(/supera lo que debe/);
    await A().post(P, { amount: 100, method: 'BITCOIN' }).expect(400);
    await A().post(P, { amount: 100, method: 'EFECTIVO', paymentDate: addDays(today, 1) }).expect(400);
    const p1 = (await A().post(P, { amount: 100750, method: 'NEQUI', paymentDate: addDays(today, -5), reference: 'M123' }).expect(201)).body;
    expect([p1.balance, p1.status, p1.interest, p1.payments[0].interestPortion]).toEqual([200000, 'PARCIAL', 500, 750]);
    await A().post(P, { amount: 100, method: 'EFECTIVO', paymentDate: addDays(today, -6) }).expect(400);
    const p2 = (await A().post(P, { amount: 200500, method: 'TRANSFERENCIA' }).expect(201)).body;
    expect([p2.status, p2.totalDue]).toEqual(['PAGADA', 0]);
    await A().post(P, { amount: 1, method: 'EFECTIVO' }).expect(400);
    await A().post(`${P}/${p1.payments[0].id}/void`, { reason: 'error' }).expect(400);
    const u = (await A().post(`${P}/${p2.payments[0].id}/void`, { reason: 'Valor equivocado' }).expect(201)).body;
    expect([u.status, u.balance, u.interest, u.payments[0].voidReason]).toEqual(['PARCIAL', 200000, 500, 'Valor equivocado']);
    await A().post(`/receivables/${cobro}/void`, { reason: 'x' }).expect(400);
  });

  it('dos pagos a la vez no cobran de más y dos cobros a la vez no pasan el cupo', async () => {
    const pagos = await Promise.all([1, 2].map(() => A().post(`/receivables/${cobro}/payments`, { amount: 200500, method: 'EFECTIVO' })));
    expect(pagos.map((r) => r.status).sort()).toEqual([201, 400]);
    const nuevos = await Promise.all([1, 2, 3, 4].map((i) => A().post('/receivables', { customerId: c1, concept: `Simultáneo ${i}`, amount: 1000 })));
    expect(nuevos.map((r) => r.status).sort()).toEqual([201, 201, 403, 403]);
    expect(nuevos.filter((r) => r.status === 201).map((r) => r.body.number).sort()).toEqual([3, 4]);
    expect(nuevos.find((r) => r.status === 403)!.body.code).toBe('LIMITE_COBROS');
  });

  it('anular un cobro libera el cupo; un cliente con cobros abiertos no se archiva', async () => {
    const [r] = (await A().get('/receivables?q=Simult').expect(200)).body;
    await A().post(`/receivables/${r.id}/void`, {}).expect(400);
    await A().post(`/receivables/${r.id}/void`, { reason: 'Duplicado' }).expect(201);
    await A().post(`/customers/${c1}/archive`).expect(400);
    expect((await A().get('/status').expect(200)).body.plan).toEqual(expect.objectContaining({ usage: { customers: 2, charges: 3 }, limits: { customers: 2, charges: 4 } }));
  });

  it('listas y resumen', async () => {
    expect((await A().get('/receivables')).body.map((r: any) => r.number).sort()).toHaveLength(2);
    expect((await A().get('/receivables?status=PAGADA')).body.map((r: any) => r.number)).toEqual([2]);
    expect((await A().get('/receivables?status=ANULADA')).body).toHaveLength(1);
    expect((await A().get('/receivables?q=100%25')).body).toEqual([]);
    expect((await A().get('/receivables?q=CC-1')).body.map((r: any) => r.number)).toEqual([1]);
    await A().get('/receivables?status=OTRO').expect(400);
    const s = (await A().get('/summary')).body;
    expect(s).toEqual(expect.objectContaining({ total: 301000, overdue: 0, openCount: 2, overdueCount: 0 }));
  });

  it('una empresa no ve ni toca lo de otra', async () => {
    expect((await B().get('/customers')).body).toEqual([]);
    expect((await B().get('/receivables?status=TODOS')).body).toEqual([]);
    await B().get(`/receivables/${cobro}`).expect(404);
    await B().post(`/receivables/${cobro}/payments`, { amount: 1, method: 'EFECTIVO' }).expect(404);
    await B().post(`/receivables/${cobro}/void`, { reason: 'x' }).expect(404);
    await B().put(`/customers/${c1}`, cliente(1)).expect(404);
    await B().post('/receivables', { customerId: c1, concept: 'x', amount: 10 }).expect(404);
    // Sin límites en su plan: puede crear, con su propio consecutivo y el mismo documento
    const k = (await B().post('/customers', cliente(1)).expect(201)).body.id;
    expect((await B().post('/receivables', { customerId: k, concept: 'x', amount: 10 }).expect(201)).body.number).toBe(1);
  });
});

import { of } from 'rxjs';
import { ContractsService } from './contracts.service';

/** "Mi contrato" salía de otra empresa cuando el cliente también dependía de ella. */
describe('ContractsService.findAll · cliente', () => {
  const plan = { isBillable: true, showInLanding: true };
  const servicio = (data: any[]) => {
    const get = jest.fn((_url: string, _opts?: any) => of({ data }));
    return { get, svc: new ContractsService({ get } as any, { get: () => 'http://authoriza:3000' } as any) };
  };

  it('pide los contratos de su propia cuenta', async () => {
    const { svc, get } = servicio([]);
    expect(await svc.findAll('yo', 'adminInvoices', 'Bearer t')).toEqual([]);
    expect(get.mock.calls[0][0]).toBe('http://authoriza:3000/api/contracts/user/yo');
  });

  it('primero el que falta por firmar, luego el activo; sin los cancelados', async () => {
    const { svc } = servicio([
      { code: 'viejo', status: 'CANCELLED', package: plan },
      { code: 'actual', status: 'ACTIVE', package: plan },
      { code: 'por-firmar', status: 'PENDING', package: plan },
    ]);
    expect((await svc.findAll('yo', 'adminInvoices')).map((c: any) => c.code)).toEqual(['por-firmar', 'actual']);
  });

  it('no muestra los contratos de uso internos (comisiones)', async () => {
    const { svc } = servicio([{ code: 'uso', status: 'ACTIVE', package: { isBillable: false, showInLanding: false } }]);
    expect(await svc.findAll('yo', 'adminInvoices')).toEqual([]);
  });

  it('el administrador sigue viendo todos', async () => {
    const { svc, get } = servicio([{ code: 'a', status: 'CANCELLED', package: plan }]);
    expect(await svc.findAll('x', 'adminFactonet')).toHaveLength(1);
    expect(get.mock.calls[0][0]).toContain('/api/contracts?limit=');
  });
});

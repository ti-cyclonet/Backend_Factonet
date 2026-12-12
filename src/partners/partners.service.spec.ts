import { ForbiddenException } from '@nestjs/common';
import { PartnersService } from './partners.service';

describe('Portal del socio comercial (FactoNet)', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });
  const responder = (status: number, body: any) => {
    const fn = jest.fn(async () => ({ ok: status < 400, status, json: async () => body }) as any);
    global.fetch = fn as any;
    return fn;
  };

  it('solo el rol socioComercial lo ve', async () => {
    const fetch = responder(200, {});
    const s = new PartnersService();
    await expect(s.statement({ userId: 'u1', rol: 'empresaFactonet' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(s.statement(undefined)).rejects.toBeInstanceOf(ForbiddenException);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('pide a Authoriza el estado de cuenta del usuario del token, con la clave interna', async () => {
    process.env.INTERNAL_API_KEY = 'k';
    const fetch = responder(200, { partner: { code: 'SC-0001' } });
    const r = await new PartnersService().statement({ userId: 'u-1', rol: 'socioComercial' });
    expect(r).toEqual({ partner: { code: 'SC-0001' } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, any];
    expect(url).toMatch(/\/api\/business-partners\/internal\/statement\?userId=u-1$/);
    expect(init.headers['x-internal-key']).toBe('k');
  });

  it('usuario sin socio ligado: 404 con el mensaje de Authoriza; otros errores: 503', async () => {
    responder(404, { message: 'Tu usuario no está ligado a un socio comercial.' });
    await expect(new PartnersService().statement({ userId: 'u', rol: 'socioComercial' })).rejects.toMatchObject({ status: 404 });
    responder(500, {});
    await expect(new PartnersService().statement({ userId: 'u', rol: 'socioComercial' })).rejects.toMatchObject({ status: 503 });
  });
});

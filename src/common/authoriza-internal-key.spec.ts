import axios from 'axios';
import { authorizaOrigins, installAuthorizaInternalKey, isAuthorizaUrl } from './authoriza-internal-key';

describe('clave interna hacia Authoriza', () => {
  const env = { AUTHORIZA_API_URL: 'http://cyclonet-authoriza-api:3000/', AUTHORIZA_URL: 'https://api.cyclonet.com.co/api/auth', INTERNAL_API_KEY: 'secreta' } as any;
  const origins = authorizaOrigins(env);

  it('reconoce solo los orígenes de Authoriza', () => {
    expect(isAuthorizaUrl('http://cyclonet-authoriza-api:3000/api/contracts/tenant/1', origins)).toBe(true);
    expect(isAuthorizaUrl('https://api.cyclonet.com.co/api/auth/periods', origins)).toBe(true);
    expect(isAuthorizaUrl('http://authoriza:3000/api/periods', origins)).toBe(true);
    expect(isAuthorizaUrl('https://api.mercadopago.com/v1/payments', origins)).toBe(false);
    expect(isAuthorizaUrl('no es url', origins)).toBe(false);
  });

  describe('instalada', () => {
    const calls: { url: string; headers: Headers }[] = [];
    beforeAll(() => {
      (globalThis as any).fetch = async (input: any, init: any = {}) => {
        calls.push({ url: String(input), headers: new Headers(init.headers) });
        return new Response('{}');
      };
      expect(installAuthorizaInternalKey(env)).toBe(true);
    });
    beforeEach(() => (calls.length = 0));

    it('fetch a Authoriza lleva la clave, y respeta las cabeceras que ya traía', async () => {
      await fetch('http://cyclonet-authoriza-api:3000/api/periods', { headers: { Authorization: 'Bearer t' } });
      expect(calls[0].headers.get('x-internal-key')).toBe('secreta');
      expect(calls[0].headers.get('authorization')).toBe('Bearer t');
    });

    it('fetch a otro servicio no lleva la clave', async () => {
      await fetch('https://api.mercadopago.com/v1/payments');
      expect(calls[0].headers.get('x-internal-key')).toBeNull();
    });

    it('axios a Authoriza lleva la clave; a otro servicio no', async () => {
      const seen: Record<string, any> = {};
      const adapter = async (config: any) => {
        seen[config.url] = config.headers?.get ? config.headers.get('x-internal-key') : config.headers?.['x-internal-key'];
        return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
      };
      await axios.get('http://cyclonet-authoriza-api:3000/api/contracts/tenant/t1', { adapter });
      await axios.get('https://example.com/x', { adapter });
      expect(seen['http://cyclonet-authoriza-api:3000/api/contracts/tenant/t1']).toBe('secreta');
      expect(seen['https://example.com/x']).toBeUndefined();
    });
  });

  it('sin INTERNAL_API_KEY no instala nada', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(installAuthorizaInternalKey({} as any)).toBe(false);
  });
});

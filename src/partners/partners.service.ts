import { ForbiddenException, HttpException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { authorizaInternalHeaders } from '../common/authoriza-internal';

/** Rol del portal del socio comercial (lo asigna Authoriza al darle acceso). */
export const PARTNER_ROLE = 'socioComercial';

/**
 * Portal del socio comercial: sus clientes, sus comisiones y sus pagos.
 * Authoriza es la fuente de verdad; aquí solo se consulta el estado de cuenta
 * del usuario de la sesión (nunca de otro: el userId sale del token).
 */
@Injectable()
export class PartnersService {
  private readonly logger = new Logger(PartnersService.name);
  private readonly authorizaUrl = (process.env.AUTHORIZA_API_URL || 'http://localhost:3000').replace(/\/+$/, '');

  async statement(user: { userId?: string; rol?: string } | undefined) {
    if (user?.rol !== PARTNER_ROLE || !user.userId) throw new ForbiddenException('Esta vista es para los socios comerciales de CycloNet.');
    let res: Response;
    try {
      res = await fetch(`${this.authorizaUrl}/api/business-partners/internal/statement?userId=${encodeURIComponent(user.userId)}`, {
        headers: authorizaInternalHeaders(),
      });
    } catch (err: any) {
      this.logger.warn(`Estado de cuenta del socio: Authoriza no respondió (${err?.message || err})`);
      throw new ServiceUnavailableException('No pudimos consultar tus comisiones. Intenta de nuevo en unos minutos.');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 404) throw new HttpException(body?.message || 'Tu usuario no está ligado a un socio comercial.', 404);
      this.logger.warn(`Estado de cuenta del socio: Authoriza respondió ${res.status}`);
      throw new ServiceUnavailableException('No pudimos consultar tus comisiones. Intenta de nuevo en unos minutos.');
    }
    return body;
  }
}

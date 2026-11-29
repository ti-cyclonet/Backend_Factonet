import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminFactonetGuard } from '../auth/guards/admin-factonet.guard';
import { authorizaInternalHeaders } from '../common/authoriza-internal';
import { errorDeAuthoriza } from '../common/authoriza-error';

/**
 * Configuración → Numeración de facturas. La numeración vive en Authoriza
 * (ahí se generan las facturas); FactoNet solo la deja administrar al
 * adminFactonet. Authoriza valida los datos y responde los errores en español.
 */
@Controller('invoice-numberings')
@UseGuards(JwtAuthGuard, AdminFactonetGuard)
export class InvoiceNumberingController {
  private readonly url: string;

  constructor(private readonly http: HttpService, config: ConfigService) {
    this.url = `${config.get<string>('AUTH_SERVICE_URL', 'http://localhost:3000')}/api/invoice-numberings`;
  }

  @Get()
  list() {
    return this.call('get', '', undefined, 'No se pudo consultar la numeración de facturas.');
  }

  @Post()
  create(@Body() body: Record<string, unknown>) {
    return this.call('post', '', body, 'No se pudo crear la numeración.');
  }

  @Post(':id/activate')
  activate(@Param('id') id: string) {
    return this.call('post', `/${encodeURIComponent(id)}/activate`, {}, 'No se pudo activar la numeración.');
  }

  @Post(':id/deactivate')
  deactivate(@Param('id') id: string) {
    return this.call('post', `/${encodeURIComponent(id)}/deactivate`, {}, 'No se pudo desactivar la numeración.');
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.call('delete', `/${encodeURIComponent(id)}`, undefined, 'No se pudo borrar la numeración.');
  }

  private async call(method: 'get' | 'post' | 'delete', path: string, body: unknown, respaldo: string) {
    try {
      const headers = authorizaInternalHeaders();
      const res = method === 'post'
        ? await firstValueFrom(this.http.post(this.url + path, body, { headers }))
        : await firstValueFrom(this.http[method](this.url + path, { headers }));
      return res.data;
    } catch (e) {
      throw errorDeAuthoriza(e, respaldo);
    }
  }
}

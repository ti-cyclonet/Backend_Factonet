import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { billingScope, isClientRole } from '../common/authoriza-internal';
import { errorDeAuthoriza } from '../common/authoriza-error';

/** El inicio muestra el primero: el que falta por firmar, luego el activo. */
const ORDEN_ESTADO = ['PENDING', 'ACTIVE', 'SUSPENDED'];

/** Contratos vigentes del cliente: sin los reemplazados o borrados, y en orden. */
export function contratosDelCliente<T extends { status?: string; createdAt?: string }>(contracts: T[]): T[] {
  const orden = (c: T) => {
    const i = ORDEN_ESTADO.indexOf(String(c.status));
    return i < 0 ? ORDEN_ESTADO.length : i;
  };
  return contracts
    .filter((c) => c.status !== 'CANCELLED' && c.status !== 'DELETED')
    .sort((a, b) => orden(a) - orden(b) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

@Injectable()
export class ContractsService {
  private readonly logger = new Logger(ContractsService.name);
  private readonly authorizerUrl: string;
  private readonly EXCLUDED_TENANT_NAME = 'cyclonet';

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {
    this.authorizerUrl = this.configService.get<string>('AUTH_SERVICE_URL', 'http://localhost:3000');
  }

  async findAll(tenantId?: string, rol?: string, authToken?: string) {
    // Cliente: solo los contratos de su cuenta; admin: todos; otro rol: 403.
    // contracts/user y no contracts/tenant: el tenantId de la sesión ya es el
    // titular, y contracts/tenant lo cambia por el primer negocio del que
    // dependa (mostraba el contrato de otra empresa).
    const scope = billingScope(rol, tenantId);
    try {
      const url = 'tenantId' in scope
        ? `${this.authorizerUrl}/api/contracts/user/${scope.tenantId}`
        : `${this.authorizerUrl}/api/contracts?limit=100&offset=0`;

      const response = await firstValueFrom(
        this.httpService.get(url, {
          headers: {
            ...(authToken ? { 'Authorization': authToken } : {}),
            'Content-Type': 'application/json'
          }
        })
      );
      
      const rawData = response.data?.data || response.data || [];
      const all = Array.isArray(rawData) ? rawData : [rawData];
      const contracts = 'tenantId' in scope ? contratosDelCliente(all) : all;

      // No filtrar para adminFactonet ni adminInvoices (son sus propios datos)
      if (rol === 'adminFactonet' || isClientRole(rol)) {
        // Filter out internal/dev contracts (isBillable=false AND showInLanding=false)
        // Keep: billable contracts (paid plans) + free commercial plans (showInLanding=true)
        return contracts.filter((contract: any) => {
          const pkg = contract.package;
          if (!pkg) return true;
          const isInternal = pkg.isBillable === false && pkg.showInLanding === false;
          return !isInternal;
        });
      }
      return contracts.filter((contract: any) => !this.isCyclonetTenant(contract));
    } catch (error) {
      this.logger.error('Error fetching contracts from Authoriza:', error.message);
      // Antes devolvía []: un fallo de Authoriza se veía como "no hay contratos"
      throw errorDeAuthoriza(error, 'No se pudieron consultar los contratos. Intenta de nuevo en un momento.');
    }
  }

  private isCyclonetTenant(contract: any): boolean {
    const businessName = (contract.user?.basicData?.legalEntityData?.businessName || '').toLowerCase();
    return businessName.includes(this.EXCLUDED_TENANT_NAME);
  }

  async updateStatus(contractId: string, status: string, authToken?: string) {
    try {
      const response = await firstValueFrom(
        this.httpService.patch(`${this.authorizerUrl}/api/contracts/${contractId}/status`, 
          { status },
          {
            headers: {
              ...(authToken ? { 'Authorization': authToken } : {}),
              'Content-Type': 'application/json'
            }
          }
        )
      );
      return response.data;
    } catch (error) {
      // Propagate the original error message from Authoriza
      const message = error.response?.data?.message || error.message || 'Error updating contract status';
      const statusCode = error.response?.status || 500;
      const err = new Error(message);
      (err as any).status = statusCode;
      (err as any).response = { data: { message } };
      throw err;
    }
  }

  async uploadContractPDF(contractId: string, pdfBuffer: Buffer, authToken?: string): Promise<string> {
    try {
      const base64PDF = pdfBuffer.toString('base64');
      
      const response = await firstValueFrom(
        this.httpService.post(`${this.authorizerUrl}/api/contracts/${contractId}/pdf`,
          { pdfBuffer: base64PDF },
          {
            headers: {
              ...(authToken ? { 'Authorization': authToken } : {}),
              'Content-Type': 'application/json'
            }
          }
        )
      );
      
      return response.data.pdfUrl;
    } catch (error) {
      this.logger.error('Error uploading PDF:', error.message);
      throw errorDeAuthoriza(error, 'No se pudo subir el PDF del contrato.');
    }
  }

  async signContract(contractId: string, authToken?: string): Promise<any> {
    try {
      const response = await firstValueFrom(
        this.httpService.patch(`${this.authorizerUrl}/api/contracts/${contractId}/sign`,
          {},
          {
            headers: {
              ...(authToken ? { 'Authorization': authToken } : {}),
              'Content-Type': 'application/json'
            }
          }
        )
      );
      return response.data;
    } catch (error) {
      this.logger.error('Error signing contract:', error.message);
      const message = error.response?.data?.message || error.message || 'Error signing contract';
      const err = new Error(message);
      (err as any).status = error.response?.status || 500;
      (err as any).response = { data: { message } };
      throw err;
    }
  }

  async issueContract(contractId: string, authToken?: string): Promise<any> {
    try {
      const response = await firstValueFrom(
        this.httpService.patch(`${this.authorizerUrl}/api/contracts/${contractId}/issue`,
          {},
          {
            headers: {
              ...(authToken ? { 'Authorization': authToken } : {}),
              'Content-Type': 'application/json'
            }
          }
        )
      );
      return response.data;
    } catch (error) {
      this.logger.error('Error issuing contract:', error.message);
      const message = error.response?.data?.message || error.message || 'Error issuing contract';
      const err = new Error(message);
      (err as any).status = error.response?.status || 500;
      (err as any).response = { data: { message } };
      throw err;
    }
  }
}
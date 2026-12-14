import { AccountMap } from './puc';

/**
 * Comisiones de los socios comerciales en la contabilidad de CycloNet
 * (reglas puras, partner-commissions.spec.ts). Authoriza liquida cada mes lo
 * que se le debe a cada socio; aquí se contabiliza:
 * - CAUSACIÓN (último día del mes liquidado): gasto por comisiones al débito;
 *   retención en la fuente y comisiones por pagar al socio, al crédito.
 * - PAGO (fecha del pago): comisiones por pagar al débito, bancos al crédito.
 * PENDIENTE: validar cuentas y retención con el contador de CycloNet.
 */

export interface PartnerLiquidation {
  id: string;
  kind: 'CAUSACION' | 'PAGO';
  period: string;
  partner: { id: string; code: string; name: string; personType: string; documentType: string; documentNumber: string; email: string | null };
  grossAmount: number;
  retentionPercent: number;
  retentionAmount: number;
  netAmount: number;
  paidAt: string | null;
  paymentReference: string | null;
}

export interface PartnerVoucher {
  sourceKey: string;
  date: string;
  description: string;
  /** Cada línea con partner: true lleva al socio como tercero. */
  lines: { accountCode: string; debit?: number; credit?: number; description?: string; partner?: boolean }[];
}

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Último día de un mes 'YYYY-MM'. */
export function lastDayOf(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period}-${String(d).padStart(2, '0')}`;
}

/** Tipo de documento del tercero en FactoNet (códigos DIAN): NIT 31, cédula 13, cédula de extranjería 22. */
export function idTypeOf(documentType: string): string {
  const t = String(documentType || '').toUpperCase();
  return t === 'NIT' ? '31' : t === 'CE' ? '22' : '13';
}

export const sourceKeyOf = (l: Pick<PartnerLiquidation, 'id' | 'kind'>) =>
  `${l.kind === 'PAGO' ? 'SOCIO-PAGO' : 'SOCIO-LIQ'}:${l.id}`;

/** Comprobante de una liquidación (causación o pago), o null si no hay valor. */
export function voucherFromPartnerLiquidation(l: PartnerLiquidation, map: AccountMap): PartnerVoucher | null {
  const gasto = map.gastoComisiones || '529505';
  const porPagar = map.comisionesPorPagar || '233520';
  const retencion = map.retencionComisiones || '236520';
  const gross = r2(l.grossAmount);
  const ret = r2(l.retentionAmount);
  const net = r2(l.netAmount);
  const who = `${l.partner.code} ${l.partner.name}`;
  if (l.kind === 'CAUSACION') {
    if (!(gross > 0) || r2(ret + net) !== gross) return null;
    return {
      sourceKey: sourceKeyOf(l),
      date: lastDayOf(l.period),
      description: `Comisión socio comercial ${who} · ${l.period}`,
      lines: [
        { accountCode: gasto, debit: gross, partner: true, description: `Comisiones ${l.period}` },
        ...(ret > 0 ? [{ accountCode: retencion, credit: ret, partner: true, description: `Retención ${l.retentionPercent} %` }] : []),
        { accountCode: porPagar, credit: net, partner: true, description: `Por pagar a ${l.partner.code}` },
      ],
    };
  }
  if (!(net > 0) || !l.paidAt) return null;
  return {
    sourceKey: sourceKeyOf(l),
    date: String(l.paidAt).slice(0, 10),
    description: `Pago comisión socio comercial ${who} · ${l.period}${l.paymentReference ? ` · ${l.paymentReference}` : ''}`,
    lines: [
      { accountCode: porPagar, debit: net, partner: true, description: `Pago a ${l.partner.code}` },
      { accountCode: map.bancos, credit: net, description: l.paymentReference || 'Pago comisión' },
    ],
  };
}

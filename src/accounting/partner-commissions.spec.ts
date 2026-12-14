import { DEFAULT_ACCOUNT_MAP, PUC_BASE } from './puc';
import { idTypeOf, lastDayOf, voucherFromPartnerLiquidation } from './partner-commissions';
import { totals } from './ledger';

const liq = (extra: any = {}) => ({
  id: 'liq-1', kind: 'CAUSACION' as const, period: '2027-01',
  partner: { id: 'p1', code: 'SC-0001', name: 'Distribuidora Caribe', personType: 'J', documentType: 'NIT', documentNumber: '900111222', email: null },
  grossAmount: 10816, retentionPercent: 11, retentionAmount: 1190, netAmount: 9626, paidAt: null, paymentReference: null, ...extra,
});

describe('Comisiones de socios comerciales en la contabilidad de CycloNet', () => {
  it('las cuentas del mapa existen en el PUC base y reciben movimientos con tercero', () => {
    for (const code of [DEFAULT_ACCOUNT_MAP.gastoComisiones, DEFAULT_ACCOUNT_MAP.comisionesPorPagar, DEFAULT_ACCOUNT_MAP.retencionComisiones]) {
      expect(PUC_BASE.find((a) => a.code === code)).toEqual(expect.objectContaining({ acceptsEntries: true }));
    }
    expect(PUC_BASE.find((a) => a.code === '233520')?.requiresThirdParty).toBe(true);
  });

  it('causación: gasto contra retención y cuenta por pagar, el último día del mes', () => {
    const v = voucherFromPartnerLiquidation(liq(), DEFAULT_ACCOUNT_MAP)!;
    expect(v.sourceKey).toBe('SOCIO-LIQ:liq-1');
    expect(v.date).toBe('2027-01-31');
    expect(v.lines.map((l) => [l.accountCode, l.debit || 0, l.credit || 0])).toEqual([
      ['529505', 10816, 0], ['236520', 0, 1190], ['233520', 0, 9626],
    ]);
    expect(totals(v.lines as any)).toEqual({ debit: 10816, credit: 10816 });
    expect(v.lines.every((l) => l.partner)).toBe(true);
  });

  it('sin retención no lleva la línea de retención', () => {
    const v = voucherFromPartnerLiquidation(liq({ retentionPercent: 0, retentionAmount: 0, netAmount: 10816 }), DEFAULT_ACCOUNT_MAP)!;
    expect(v.lines.map((l) => l.accountCode)).toEqual(['529505', '233520']);
  });

  it('pago: cuenta por pagar contra bancos, en la fecha del pago', () => {
    const v = voucherFromPartnerLiquidation(liq({ kind: 'PAGO', paidAt: '2027-02-10', paymentReference: 'TRF-889' }), DEFAULT_ACCOUNT_MAP)!;
    expect(v.sourceKey).toBe('SOCIO-PAGO:liq-1');
    expect(v.date).toBe('2027-02-10');
    expect(v.lines.map((l) => [l.accountCode, l.debit || 0, l.credit || 0, !!l.partner])).toEqual([
      ['233520', 9626, 0, true], ['111005', 0, 9626, false],
    ]);
  });

  it('sin valor, descuadrada o pago sin fecha: no hay comprobante', () => {
    expect(voucherFromPartnerLiquidation(liq({ grossAmount: 0, retentionAmount: 0, netAmount: 0 }), DEFAULT_ACCOUNT_MAP)).toBeNull();
    expect(voucherFromPartnerLiquidation(liq({ netAmount: 9000 }), DEFAULT_ACCOUNT_MAP)).toBeNull();
    expect(voucherFromPartnerLiquidation(liq({ kind: 'PAGO' }), DEFAULT_ACCOUNT_MAP)).toBeNull();
  });

  it('último día del mes y tipo de documento', () => {
    expect(lastDayOf('2028-02')).toBe('2028-02-29');
    expect(lastDayOf('2027-12')).toBe('2027-12-31');
    expect(idTypeOf('NIT')).toBe('31');
    expect(idTypeOf('cc')).toBe('13');
    expect(idTypeOf('CE')).toBe('22');
  });
});

import { ReceivableState, addDays, addMonths, aging, applyPayment, chargeDate, monthLabel, interestPending, isDate, undoPayment } from './rules';

const base: ReceivableState = { status: 'PENDIENTE', dueDate: '2027-01-10', balance: 300000, paidAmount: 0, interestAccrued: 0, interestPaid: 0, interestCalcDate: null };
const terms = { lateInterestRate: 1.5, graceDays: 0 }; // $150 diarios sobre $300.000

describe('Reglas de cartera', () => {
  it('mora: solo después del vencimiento y de los días de gracia', () => {
    expect(interestPending(base, terms, '2027-01-10')).toBe(0);
    expect(interestPending(base, terms, '2027-01-20')).toBe(1500);
    expect(interestPending(base, { ...terms, graceDays: 5 }, '2027-01-20')).toBe(750);
    expect(interestPending(base, { lateInterestRate: 0, graceDays: 0 }, '2027-06-01')).toBe(0);
    expect(interestPending({ ...base, status: 'ANULADA', balance: 0, interestAccrued: 900 }, terms, '2027-06-01')).toBe(0);
  });

  it('el pago cubre primero la mora y después el capital, sin cobrarla dos veces', () => {
    const p = applyPayment(base, terms, 101500, '2027-01-20') as any;
    expect([p.interestPortion, p.capitalPortion]).toEqual([1500, 100000]);
    const r = { ...base, ...p.next };
    expect([r.status, r.balance]).toEqual(['PARCIAL', 200000]);
    expect(interestPending(r, terms, '2027-01-20')).toBe(0);
    expect(interestPending(r, terms, '2027-01-30')).toBe(1000);
  });

  it('un pago menor que la mora deja el resto causado', () => {
    const p = applyPayment(base, terms, 500, '2027-01-20') as any;
    const r = { ...base, ...p.next };
    expect([p.capitalPortion, r.balance, interestPending(r, terms, '2027-01-20')]).toEqual([0, 300000, 1000]);
  });

  it('pagar todo lo cierra; pagar de más no se acepta', () => {
    expect((applyPayment(base, terms, 301500, '2027-01-20') as any).next).toEqual(expect.objectContaining({ status: 'PAGADA', balance: 0 }));
    expect(applyPayment(base, terms, 301501, '2027-01-20')).toEqual({ error: 'EXCEDE', due: 301500 });
  });

  it('anular el pago deja el cobro como estaba', () => {
    const p = applyPayment(base, terms, 101500, '2027-01-20') as any;
    const undo = (r: ReceivableState, prev: ReceivableState, x: any) => ({ ...r, ...undoPayment(r, { ...x, prevInterestAccrued: prev.interestAccrued, prevInterestCalcDate: prev.interestCalcDate }) });
    const one = { ...base, ...p.next };
    expect(undo(one, base, p)).toEqual(base);
    const p2 = applyPayment(one, terms, 201000, '2027-01-30') as any;
    const two = { ...one, ...p2.next };
    expect(two.status).toBe('PAGADA');
    expect(undo(two, one, p2)).toEqual(one);
  });

  it('antigüedad por días de atraso', () => {
    const d = (n: number) => ({ dueDate: addDays('2027-06-01', -n), balance: 10 });
    expect(aging([d(-3), d(0), d(1), d(30), d(31), d(60), d(61), d(90), d(91)], '2027-06-01')).toEqual({ current: 20, d30: 20, d60: 20, d90: 20, more: 10 });
  });

  it('fechas de un contrato: el día 31 usa el último del mes corto y luego vuelve', () => {
    expect([1, 2, 3, 13].map((n) => addMonths('2027-01-31', n))).toEqual(['2027-02-28', '2027-03-31', '2027-04-30', '2028-02-29']);
    expect(addMonths('2027-11-15', 3)).toBe('2028-02-15');
    expect(chargeDate('2027-01-31', 1, (d) => d > '2027-02-28')).toBe('2027-03-31');
    expect(chargeDate('2027-01-10', 3, (d) => d >= '2027-04-11')).toBe('2027-07-10');
    expect(monthLabel('2027-01-31')).toBe('enero de 2027');
  });

  it('fechas inexistentes no valen', () => {
    expect([isDate('2027-02-28'), isDate('2027-02-30'), isDate('27-1-1'), isDate(null)]).toEqual([true, false, false, false]);
  });
});

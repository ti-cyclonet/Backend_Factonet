import type { ReceivableStatus } from './entities';

/** Reglas de cartera puras (rules.spec.ts): mora, reparto de un pago y antigüedad. */

export const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const isDate = (s: unknown): s is string => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
/** Hoy en Colombia (YYYY-MM-DD). */
export const todayCo = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

const DAY = 86_400_000;
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export interface InterestTerms { lateInterestRate: number; graceDays: number }
export interface ReceivableState {
  status: ReceivableStatus;
  dueDate: string;
  balance: number;
  paidAmount: number;
  interestAccrued: number;
  interestPaid: number;
  interestCalcDate: string | null;
}

export const isOpen = (s: ReceivableStatus) => s === 'PENDIENTE' || s === 'PARCIAL';

/**
 * Mora por cobrar a una fecha: la causada y no pagada más la que corre sobre el
 * capital desde el último pago (o desde vencimiento + días de gracia).
 * Interés simple diario = tasa mensual / 30.
 */
export function interestPending(r: ReceivableState, terms: InterestTerms, asOf: string): number {
  const frozen = Math.max(0, r2(r.interestAccrued - r.interestPaid));
  if (!isOpen(r.status) || r.balance <= 0 || !(terms.lateInterestRate > 0)) return isOpen(r.status) ? frozen : 0;
  const graceEnd = addDays(r.dueDate, terms.graceDays || 0);
  const start = r.interestCalcDate && r.interestCalcDate > graceEnd ? r.interestCalcDate : graceEnd;
  const days = Math.max(0, daysBetween(start, asOf));
  return r2(frozen + r.balance * (terms.lateInterestRate / 100 / 30) * days);
}

/** Reparte un pago: primero la mora, el resto a capital. Devuelve el nuevo estado del cobro. */
export function applyPayment<T extends ReceivableState>(r: T, terms: InterestTerms, amount: number, date: string) {
  const interest = interestPending(r, terms, date);
  const due = r2(r.balance + interest);
  if (amount > due) return { error: 'EXCEDE' as const, due };
  const interestPortion = r2(Math.min(amount, interest));
  const capitalPortion = r2(amount - interestPortion);
  const balance = r2(r.balance - capitalPortion);
  const next = {
    interestAccrued: r2(interest + r.interestPaid),
    interestPaid: r2(r.interestPaid + interestPortion),
    interestCalcDate: date,
    paidAmount: r2(r.paidAmount + capitalPortion),
    balance,
    status: (balance <= 0 ? 'PAGADA' : 'PARCIAL') as ReceivableStatus,
  };
  return { interestPortion, capitalPortion, next, due };
}

/** Deshace un pago (el último): el cobro queda como estaba antes de registrarlo. */
export function undoPayment(r: ReceivableState, p: { interestPortion: number; capitalPortion: number; prevInterestAccrued: number; prevInterestCalcDate: string | null }) {
  const paidAmount = r2(r.paidAmount - p.capitalPortion);
  const interestPaid = r2(r.interestPaid - p.interestPortion);
  return {
    paidAmount,
    interestPaid,
    balance: r2(r.balance + p.capitalPortion),
    interestAccrued: p.prevInterestAccrued,
    interestCalcDate: p.prevInterestCalcDate,
    status: (paidAmount > 0 || interestPaid > 0 ? 'PARCIAL' : 'PENDIENTE') as ReceivableStatus,
  };
}

/** Capital por cobrar según los días de atraso. */
export function aging(rows: { dueDate: string; balance: number }[], today: string) {
  const a = { current: 0, d30: 0, d60: 0, d90: 0, more: 0 };
  for (const r of rows) {
    const late = daysBetween(r.dueDate, today);
    a[late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'more'] += r.balance;
  }
  return { current: r2(a.current), d30: r2(a.d30), d60: r2(a.d60), d90: r2(a.d90), more: r2(a.more) };
}

/** Fecha `months` meses después, en el mismo día; en los meses cortos, el último. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * Primera fecha de cobro del contrato que cumple `ok`, contando siempre desde el
 * primer cobro: el día 31 pasa por el 28 de febrero y vuelve al 31 en marzo.
 */
export function chargeDate(firstDate: string, everyMonths: number, ok: (d: string) => boolean): string {
  for (let i = 0; ; i++) {
    const d = addMonths(firstDate, i * everyMonths);
    if (ok(d)) return d;
  }
}

/** "enero de 2027" */
export const monthLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });

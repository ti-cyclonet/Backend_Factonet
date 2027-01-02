import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Cobranza de las empresas que contratan FactoNet: sus clientes, lo que les
 * cobran y los pagos que reciben. Todo lleva companyId (acc_companies).
 */

/** Los numeric llegan de Postgres como texto. */
const money = { type: 'numeric' as const, precision: 16, scale: 2, default: 0, transformer: { to: (v: number) => v, from: (v: string | null) => (v === null ? null : Number(v)) } };

@Entity('col_customers')
@Index(['companyId', 'idNumber'], { unique: true })
export class ColCustomer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  companyId: string;

  /** Códigos DIAN: 13 cédula, 31 NIT… */
  @Column({ type: 'varchar', length: 3, default: '13' })
  idType: string;

  @Column({ type: 'varchar', length: 30 })
  idNumber: string;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone: string | null;

  /** Plazo propio en días; null = el de la configuración. */
  @Column({ type: 'smallint', nullable: true })
  termDays: number | null;

  /** Archivado: no se le crean cobros y no ocupa cupo del plan. */
  @Column({ type: 'boolean', default: true })
  active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

export type ReceivableStatus = 'PENDIENTE' | 'PARCIAL' | 'PAGADA' | 'ANULADA';

@Entity('col_receivables')
@Index(['companyId', 'number'], { unique: true })
@Index(['companyId', 'status'])
@Index(['companyId', 'customerId'])
export class ColReceivable {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  companyId: string;

  @Column({ type: 'uuid' })
  customerId: string;

  /** Consecutivo por empresa. */
  @Column({ type: 'integer' })
  number: number;

  @Column({ type: 'varchar', length: 300 })
  concept: string;

  /** Número de la factura u otro documento de la empresa. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  reference: string | null;

  @Column({ type: 'date' })
  issueDate: string;

  @Column({ type: 'date' })
  dueDate: string;

  @Column(money)
  amount: number;

  /** Capital abonado y capital por cobrar (sin intereses). */
  @Column(money)
  paidAmount: number;

  @Column(money)
  balance: number;

  @Column({ type: 'varchar', length: 10, default: 'PENDIENTE' })
  status: ReceivableStatus;

  /** Mora causada hasta interestCalcDate, y la parte ya pagada. */
  @Column(money)
  interestAccrued: number;

  @Column(money)
  interestPaid: number;

  @Column({ type: 'date', nullable: true })
  interestCalcDate: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  voidReason: string | null;

  @Column({ type: 'varchar', length: 255 })
  createdBy: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export const PAYMENT_METHODS = ['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'TARJETA', 'OTRO'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

@Entity('col_payments')
@Index(['companyId', 'paymentDate'])
@Index(['receivableId'])
export class ColPayment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  companyId: string;

  @Column({ type: 'uuid' })
  receivableId: string;

  /** Orden de registro dentro del cobro: solo se anula el último. */
  @Column({ type: 'integer' })
  seq: number;

  @Column(money)
  amount: number;

  @Column(money)
  interestPortion: number;

  @Column(money)
  capitalPortion: number;

  @Column({ type: 'varchar', length: 15 })
  method: PaymentMethod;

  @Column({ type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ type: 'date' })
  paymentDate: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  notes: string | null;

  /** Mora del cobro antes de este pago, para poder deshacerlo. */
  @Column(money)
  prevInterestAccrued: number;

  @Column({ type: 'date', nullable: true })
  prevInterestCalcDate: string | null;

  @Column({ type: 'varchar', length: 255 })
  createdBy: string;

  @Column({ type: 'timestamptz', nullable: true })
  voidedAt: Date | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  voidReason: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  voidedBy: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

@Entity('col_settings')
export class ColSettings {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', unique: true })
  companyId: string;

  /** Plazo de los cobros nuevos, en días. */
  @Column({ type: 'smallint', default: 30 })
  termDays: number;

  /** Interés de mora mensual en % (0 = no se cobra). */
  @Column(money)
  lateInterestRate: number;

  /** Días después del vencimiento sin cobrar mora. */
  @Column({ type: 'smallint', default: 0 })
  graceDays: number;
}

export const COLLECTION_ENTITIES = [ColCustomer, ColReceivable, ColPayment, ColSettings];

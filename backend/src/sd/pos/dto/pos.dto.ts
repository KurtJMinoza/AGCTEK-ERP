import { Type } from 'class-transformer'
import {
    ArrayMinSize,
    IsArray,
    IsEmail,
    IsIn,
    IsNumber,
    IsObject,
    IsOptional,
    IsString,
    IsNotEmpty,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from 'class-validator'
import { RETAIL_SALES_DIVISIONS } from '../../dto/sales-order.dto'
import { POS_TENDER_METHODS } from '../pos.constants'

/** One tender of a POS sale (a sale may carry several). */
export class PosTenderDto {
    @IsIn(POS_TENDER_METHODS)
    method!: (typeof POS_TENDER_METHODS)[number]

    /** Amount of the sale this tender covers. */
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0.01)
    amount!: number

    /** Cash handed over (may exceed `amount` — the surplus is the change). */
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    tenderAmount?: number

    @IsOptional()
    @IsString()
    @MaxLength(120)
    referenceNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    provider?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    bankName?: string

    @IsOptional()
    @IsString()
    transactionDate?: string

    @IsOptional()
    @IsString()
    @MaxLength(60)
    employeeNumber?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    employeeName?: string

    @IsOptional()
    @IsString()
    employeeUserId?: string

    @IsOptional()
    @IsString()
    @MaxLength(120)
    payrollReference?: string

    /** Cashier that confirmed the tender; without it the tender stays pending. */
    @IsOptional()
    @IsString()
    verifiedBy?: string
}

/** One cart line of a POS sale. */
export class PosCheckoutLineDto {
    @IsString()
    @IsNotEmpty()
    sku!: string

    @IsOptional()
    @IsString()
    variantId?: string

    @IsOptional()
    @IsString()
    variantName?: string

    @IsOptional()
    @IsString()
    description?: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0.01)
    quantity!: number

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    unitPrice!: number
}

export class PosCheckoutDto {
    /**
     * Cashier shift that collects the sale. Optional: when the terminal has no
     * shift yet, the server opens one for the register (opening float 0).
     */
    @IsOptional()
    @IsString()
    posSessionId?: string

    /** Company scope of the branch the register sells for. */
    @IsOptional()
    @IsString()
    companyId?: string

    /** Register the terminal runs on. */
    @IsOptional()
    @IsString()
    terminalCode?: string

    /** Guards a repeated checkout of the same cart. */
    @IsString()
    @IsNotEmpty()
    idempotencyKey!: string

    @IsIn(RETAIL_SALES_DIVISIONS)
    divisionId!: (typeof RETAIL_SALES_DIVISIONS)[number]

    @IsString()
    @IsNotEmpty()
    branchId!: string

    /** Customer Master id (walk-in customers use the walk-in account). */
    @IsString()
    @IsNotEmpty()
    customerId!: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    customerName?: string

    /** Cashier (User id) serving the terminal. */
    @IsOptional()
    @IsString()
    cashierUserId?: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => PosCheckoutLineDto)
    lines!: PosCheckoutLineDto[]

    /** Transaction-level discount. */
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    discountAmount?: number

    /**
     * What the customer pays at the register. A CHARGE (pay later) sale takes
     * no payment now, so the tenders are optional (and must be empty) there;
     * every other mode needs at least one tender.
     */
    @ValidateIf(
        (dto: PosCheckoutDto) =>
            dto.paymentMode !== 'CHARGE' && dto.paymentMode !== 'DEPOSIT',
    )
    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => PosTenderDto)
    tenders?: PosTenderDto[]

    /**
     * FULL | SPLIT | DOWN_PAYMENT | CHARGE — how the customer pays.
     * CHARGE: the customer takes the goods now and pays the whole total later
     * (in one or several collections) against a receivable.
     */
    @IsOptional()
    @IsIn(['FULL', 'SPLIT', 'DOWN_PAYMENT', 'CHARGE', 'DEPOSIT'])
    paymentMode?: 'FULL' | 'SPLIT' | 'DOWN_PAYMENT' | 'CHARGE' | 'DEPOSIT'

    /** PERCENTAGE | FIXED — how the down-payment amount was chosen. */
    @IsOptional()
    @IsIn(['PERCENTAGE', 'FIXED'])
    downPaymentType?: 'PERCENTAGE' | 'FIXED'

    /** Percentage of the total (e.g. 50 for 50%). */
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    downPaymentPct?: number

    /** Absolute down-payment amount the tenders must cover. */
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    downPaymentAmount?: number

    /**
     * When the remaining balance is due. Required for a CHARGE sale (ISO date,
     * not in the past); optional for a down payment.
     */
    @IsOptional()
    @IsString()
    dueDate?: string

    /** Free-text payment remarks captured at Take Payment (stored on the sale). */
    @IsOptional()
    @IsString()
    @MaxLength(500)
    remarks?: string

    @IsOptional()
    @IsString()
    createdBy?: string
}

/** Void of a completed POS sale. */
export class PosVoidDto {
    /** Why the sale is voided (kept on the sale and in the audit). */
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    /** Cashier (User id) that voided the sale. */
    @IsOptional()
    @IsString()
    voidedBy?: string
}

/** Authorized reclassification of posted POS payment state. */
export class PosPaymentCorrectionDto {
    @IsIn(['UNPAID', 'PARTIALLY_PAID', 'PAID'])
    targetPaymentStatus!: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'

    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    /** Required for PAID / PARTIALLY_PAID: actual captured tender evidence. */
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => PosTenderDto)
    tenders?: PosTenderDto[]

    @IsOptional()
    @IsString()
    posSessionId?: string

    /** Client retry key; one correction journal per key. */
    @IsString()
    @IsNotEmpty()
    @MaxLength(160)
    idempotencyKey!: string
}

/** Finish a POS sale whose checkout stopped after the order was recorded. */
export class PosCompleteDto {
    /** Cashier (User id) finishing the sale. */
    @IsOptional()
    @IsString()
    completedBy?: string
}

/** A customer typed at the register (existing customer or first-time buyer). */
export class PosCustomerDto {
    /** Name of the customer (an individual or a company). */
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    name!: string

    /** Person to contact; defaults to the name. */
    @IsOptional()
    @IsString()
    @MaxLength(120)
    contactName?: string

    @IsOptional()
    @IsEmail()
    @MaxLength(200)
    email?: string

    @IsOptional()
    @IsString()
    @MaxLength(40)
    phone?: string

    /** Defaults to NON_CREDIT (a walk-in cash customer). */
    @IsOptional()
    @IsIn(['NON_CREDIT', 'CREDIT'])
    customerAccountType?: string

    /** Required for a CREDIT account. */
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    creditLimit?: number

    @IsOptional()
    @IsString()
    createdBy?: string
}

/**
 * Amount due of a running cart (server-side prices, discount and tax).
 * The terminal quotes the cart before the tender screen so the cashier
 * collects the amount the server will ask for.
 */
export class PosQuoteDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    /** Attached Customer Master id. Blank and WALK-IN price as a walk-in. */
    @IsOptional()
    @IsString()
    @MaxLength(64)
    customerId?: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsIn(RETAIL_SALES_DIVISIONS)
    divisionId!: (typeof RETAIL_SALES_DIVISIONS)[number]

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => PosCheckoutLineDto)
    lines!: PosCheckoutLineDto[]

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    discountAmount?: number
}

export class OpenPosSessionDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsString()
    @IsNotEmpty()
    branchId!: string

    @IsString()
    @IsNotEmpty()
    terminalCode!: string

    @IsString()
    @IsNotEmpty()
    cashierUserId!: string

    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    openingCash?: number

    /** Optional business date for new sales in this shift (YYYY-MM-DD). */
    @IsOptional()
    @IsString()
    businessDate?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    businessDateReason?: string

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string
}

export class SetPosSessionBusinessDateDto {
    /** Business date applied to new POS checkouts (YYYY-MM-DD). Null clears override. */
    @IsOptional()
    @IsString()
    businessDate?: string | null

    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    @IsOptional()
    @IsString()
    setBy?: string
}

export class CorrectPosTransactionDateDto {
    /** Corrected commercial / business date (YYYY-MM-DD). */
    @IsString()
    @IsNotEmpty()
    transactionDate!: string

    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string

    /** Supervisor / manager performing the correction. */
    @IsString()
    @IsNotEmpty()
    supervisorUserId!: string
}

export class ClosePosSessionDto {
    /** Cash counted in the drawer at close. */
    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0)
    countedCash!: number

    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string

    @IsOptional()
    @IsString()
    closedBy?: string
}

export class HoldPosSaleDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsString()
    posSessionId?: string

    @IsOptional()
    @IsString()
    @MaxLength(200)
    customerName?: string

    /** Parked cart: lines and totals captured by the terminal. */
    @IsObject()
    payload!: Record<string, unknown>

    @IsOptional()
    @IsString()
    createdBy?: string
}

export class ListPosSessionsQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsIn(['OPEN', 'CLOSED'])
    status?: string
}

/** Standalone customer deposit (advance liability; no sale revenue). */
export class PosDepositDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsString()
    @IsNotEmpty()
    customerId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsNumber({ maxDecimalPlaces: 2 })
    @Min(0.01)
    depositAmount!: number

    @IsOptional()
    @IsString()
    currency?: string

    @IsOptional()
    @IsString()
    reference?: string

    @IsOptional()
    @IsString()
    idempotencyKey?: string

    @IsArray()
    @ArrayMinSize(1)
    @ValidateNested({ each: true })
    @Type(() => PosTenderDto)
    tenders!: PosTenderDto[]
}

export class ListPosHoldsQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    branchId?: string

    @IsOptional()
    @IsIn(['HELD', 'RESUMED', 'DISCARDED'])
    status?: string
}

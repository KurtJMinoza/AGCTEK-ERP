import {
    Equals,
    IsBoolean,
    IsDate,
    IsEmail,
    IsIn,
    ValidateIf,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    Matches,
    Max,
    MaxLength,
    Min,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import {
    PAYMENT_METHODS,
    REFERRAL_SOURCES,
    RESELLER_REGISTRATION_STATUSES,
    type ResellerPaymentMethod,
    type ResellerReferralSource,
    type ResellerRegistrationStatus,
} from '../reseller.constants'
import { REBATE_BASES } from '../rebate-engine'
import { MEMBERSHIP_MODES, type MembershipMode } from '../membership-engine'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)
const upper = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value
const normalizeEmail = ({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value

/** Money stays a decimal string. The service parses it with Prisma.Decimal, never with JS floats. */
const MONEY = /^\d{1,16}(\.\d{1,2})?$/

export class ListResellersQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsIn(RESELLER_REGISTRATION_STATUSES)
    status?: ResellerRegistrationStatus

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(100)
    search?: string

    @IsOptional()
    @Transform(({ value }) => value === true || value === 'true')
    @IsBoolean()
    paymentUnverified?: boolean

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    pageSize?: number
}

export class LookupResellerQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @Transform(upper)
    @IsString()
    @Matches(/^RSL-\d{6}$/, { message: 'Reseller ID must look like RSL-000001' })
    code!: string
}

export class ResellerRegistrationFieldsDto {
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    fullName!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    nickname!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(200)
    businessName!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(40)
    mobile!: string

    @Transform(normalizeEmail)
    @IsEmail({}, { message: 'A valid email is required' })
    @MaxLength(200)
    email!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(120)
    fbAccount!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(120)
    messagingHandle!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(120)
    cityProvince!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(300)
    address!: string

    @IsString()
    @IsNotEmpty()
    tierId!: string

    /** Active reseller code. Required when referralSource is REFERRED_BY_RESELLER. */
    @IsOptional()
    @Transform(upper)
    @IsString()
    @MaxLength(20)
    recruiterCode?: string | null

    @IsIn(REFERRAL_SOURCES)
    referralSource!: ResellerReferralSource

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(200)
    referralSourceOther?: string | null

    @IsIn(PAYMENT_METHODS)
    paymentMethod!: ResellerPaymentMethod

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(80)
    paymentReference?: string | null

    /**
     * Ignored as the stored amount. Sent only so a mismatched client value is rejected
     * instead of being stored.
     */
    @IsOptional()
    @Matches(MONEY, { message: 'paymentAmount must be a decimal amount' })
    paymentAmount?: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    preferredCourier!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(300)
    deliveryAddress!: string

    @Matches(MONEY, { message: 'shippingFee must be a decimal amount' })
    shippingFee!: string

    @Equals(true, { message: 'Applicant must confirm the details' })
    confirmedDetails!: boolean

    @Equals(true, { message: 'Applicant must accept the terms' })
    acceptedTerms!: boolean

    /** Existing SD customer. Empty means approval creates one. */
    @IsOptional()
    @Transform(({ value }) => (value === '' || value === null || value === undefined ? null : value))
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsString()
    @IsNotEmpty()
    customerId?: string | null
}

export class CreateResellerRegistrationDto extends ResellerRegistrationFieldsDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsOptional()
    @IsString()
    @IsNotEmpty()
    leadId?: string
}

/** Same fields as create. Status, snapshots, and verification are not client-writable. */
export class UpdateResellerRegistrationDto extends ResellerRegistrationFieldsDto {}

export class RejectResellerDto {
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(500)
    reason!: string
}

/** Suspend, reactivate, or terminate. The reason is kept on the profile and in history. */
export class ChangeResellerStatusDto {
    @Transform(trim)
    @IsString()
    @IsNotEmpty({ message: 'A reason is required' })
    @MaxLength(500)
    reason!: string
}

export class ListTiersQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string
}

export class UpsertResellerSettingsDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @IsBoolean()
    enabled!: boolean

    @IsIn(REBATE_BASES)
    rebateBase!: (typeof REBATE_BASES)[number]

    @IsBoolean()
    packageEarnsRebate!: boolean

    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(3650)
    rebateHoldDays!: number

    @IsOptional()
    @Transform(({ value }) => (value === null || value === undefined || value === '' ? null : Number(value)))
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsInt()
    @Min(1)
    @Max(120)
    rebateMaxMonths?: number | null

    @IsOptional()
    @Transform(({ value }) => (value === null || value === undefined || value === '' ? null : Number(value)))
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsInt()
    @Min(1)
    @Max(100000)
    rebateMaxOrders?: number | null

    /** Omitted membership fields keep their current values. */
    @IsOptional()
    @IsIn(MEMBERSHIP_MODES)
    membershipMode?: MembershipMode

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(120)
    membershipTermMonths?: number

    @IsOptional()
    @Matches(MONEY, { message: 'renewalMinPurchase must be a decimal amount' })
    renewalMinPurchase?: string

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(365)
    renewalGraceDays?: number
}

/** null clears the product; undefined leaves it unchanged. */
const optionalId = ({ value }: { value: unknown }) =>
    value === '' || value === null ? null : typeof value === 'string' ? value.trim() : value

export class CreateResellerTierDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @Transform(upper)
    @IsString()
    @Matches(/^[A-Z0-9_]{2,20}$/)
    code!: string

    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    name!: string

    @Matches(MONEY)
    packageAmount!: string

    @Matches(MONEY)
    discountPct!: string

    @Matches(MONEY)
    rebatePct!: string

    @IsOptional()
    @Type(() => Date)
    @IsDate()
    effectiveFrom?: Date

    /** SD product sold when a reseller buys this tier's package. */
    @IsOptional()
    @Transform(optionalId)
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsString()
    @IsNotEmpty()
    packageProductId?: string | null

    /** SD product sold for an upgrade into this tier. Falls back to the package product. */
    @IsOptional()
    @Transform(optionalId)
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsString()
    @IsNotEmpty()
    upgradeProductId?: string | null
}

export class UpdateResellerTierDto {
    @IsOptional()
    @Transform(trim)
    @IsString()
    @IsNotEmpty()
    @MaxLength(80)
    name?: string

    @IsOptional()
    @Matches(MONEY)
    packageAmount?: string

    @IsOptional()
    @Matches(MONEY)
    discountPct?: string

    @IsOptional()
    @Matches(MONEY)
    rebatePct?: string

    @IsOptional()
    @IsBoolean()
    isActive?: boolean

    @IsOptional()
    @Transform(optionalId)
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsString()
    @IsNotEmpty()
    packageProductId?: string | null

    @IsOptional()
    @Transform(optionalId)
    @ValidateIf((_, value) => value !== null && value !== undefined)
    @IsString()
    @IsNotEmpty()
    upgradeProductId?: string | null
}

export class RequestResellerUpgradeDto {
    @IsString()
    @IsNotEmpty()
    toTierId!: string

    @IsIn(PAYMENT_METHODS)
    paymentMethod!: ResellerPaymentMethod

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(80)
    paymentReference?: string | null

    @Matches(MONEY, { message: 'shippingFee must be a decimal amount' })
    shippingFee!: string
}

export class ResellerUpgradeReasonDto {
    @Transform(trim)
    @IsString()
    @IsNotEmpty({ message: 'A reason is required' })
    @MaxLength(500)
    reason!: string
}

export class PutCustomerReferralDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string

    @Transform(upper)
    @IsString()
    @Matches(/^RSL-\d{6}$/)
    resellerCode!: string

    /** Required when a referral already exists. Only admin and super_admin may set it. */
    @IsOptional()
    @IsBoolean()
    override?: boolean
}

export class GetCustomerReferralQueryDto {
    @IsString()
    @IsNotEmpty()
    companyId!: string
}

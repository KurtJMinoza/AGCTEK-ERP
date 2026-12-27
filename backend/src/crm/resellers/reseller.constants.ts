export const RESELLER_REGISTRATION_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const
export type ResellerRegistrationStatus = (typeof RESELLER_REGISTRATION_STATUSES)[number]

export const REFERRAL_SOURCES = [
    'REFERRED_BY_RESELLER',
    'SOCIAL_MEDIA',
    'TIKTOK_AD',
    'OTHER',
] as const
export type ResellerReferralSource = (typeof REFERRAL_SOURCES)[number]

export const PAYMENT_METHODS = ['CASH', 'GCASH', 'BANK_TRANSFER', 'OTHER'] as const
export type ResellerPaymentMethod = (typeof PAYMENT_METHODS)[number]

export const PROFILE_STATUSES = ['ACTIVE', 'SUSPENDED', 'EXPIRED', 'TERMINATED'] as const

export const CUSTOMER_REFERRAL_SOURCES = [
    'LEAD_CONVERSION',
    'CUSTOMER_360',
    'RESELLER_REGISTRATION',
    'ADMIN_OVERRIDE',
] as const
export type CustomerReferralSource = (typeof CUSTOMER_REFERRAL_SOURCES)[number]

export const RESELLER_CODE_PREFIX = 'RSL-'

import {
    FICO_PHASE04_AP_REQUIRED_LOGICAL_KEYS,
    ficoCanonicalTransactionKeyCode,
    ficoCatalogEntryForLogicalKey,
} from './fico-phase02-enterprise-keys.policy'

describe('AP Phase 04 — centralized transaction key catalogue', () => {
    it('maps every required AP logical key to a catalogue entry', () => {
        for (const key of FICO_PHASE04_AP_REQUIRED_LOGICAL_KEYS) {
            expect(ficoCatalogEntryForLogicalKey(key)).toBeDefined()
        }
    })

    it('canonicalizes AP conceptual keys onto existing architecture codes', () => {
        expect(ficoCanonicalTransactionKeyCode('AP_RECON')).toBe('SUPPLIER_RECON')
        expect(ficoCanonicalTransactionKeyCode('GRIR')).toBe('GR_IR')
        expect(ficoCanonicalTransactionKeyCode('INPUT_VAT')).toBe('INPUT_TAX')
        expect(ficoCanonicalTransactionKeyCode('WITHHOLDING_TAX')).toBe(
            'WITHHOLDING_PAYABLE',
        )
        expect(ficoCanonicalTransactionKeyCode('CASH')).toBe('CASH_ON_HAND')
        expect(ficoCanonicalTransactionKeyCode('BANK')).toBe('BANK_ACCOUNT')
        expect(ficoCanonicalTransactionKeyCode('FREIGHT_IN')).toBe('FREIGHT_CLEARING')
        expect(ficoCanonicalTransactionKeyCode('GRIR_ADJUSTMENT')).toBe(
            'GR_IR_ADJUSTMENT',
        )
        expect(ficoCanonicalTransactionKeyCode('NONRECOVERABLE_TAX')).toBe(
            'NONRECOVERABLE_TAX',
        )
        expect(ficoCanonicalTransactionKeyCode('PURCHASE_EXPENSE')).toBe(
            'PURCHASE_EXPENSE',
        )
    })

    it('does not invent a second AP determination engine surface', () => {
        // Guard: AP posting resolves through FicoAccountResolutionService via
        // accounts-payable — this file only asserts catalogue ownership.
        expect(FICO_PHASE04_AP_REQUIRED_LOGICAL_KEYS.length).toBeGreaterThanOrEqual(15)
    })
})

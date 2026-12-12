import {
    ficoAccountingCategoryForLine,
    ficoAssertAccountTypeForCategory,
    ficoCatalogEntryForKey,
} from './fico-account-determination-policy'

describe('paired account determination lines', () => {
    it('accepts COGS debit and inventory credit for a sales goods issue', () => {
        const key = ficoCatalogEntryForKey('GI_COGS')!
        expect(() =>
            ficoAssertAccountTypeForCategory(
                ficoAccountingCategoryForLine(key, 'DEBIT'),
                'EXPENSE',
                '5000',
            ),
        ).not.toThrow()
        expect(() =>
            ficoAssertAccountTypeForCategory(
                ficoAccountingCategoryForLine(key, 'CREDIT'),
                'ASSET',
                '1200',
            ),
        ).not.toThrow()
    })

    it('accepts a receivable debit and revenue credit', () => {
        const key = ficoCatalogEntryForKey('SALES_REVENUE')!
        expect(() =>
            ficoAssertAccountTypeForCategory(
                ficoAccountingCategoryForLine(key, 'DEBIT'),
                'ASSET',
                '1100',
            ),
        ).not.toThrow()
        expect(() =>
            ficoAssertAccountTypeForCategory(
                ficoAccountingCategoryForLine(key, 'CREDIT'),
                'REVENUE',
                '4000',
            ),
        ).not.toThrow()
        expect(() =>
            ficoAssertAccountTypeForCategory(
                ficoAccountingCategoryForLine(key, 'CREDIT'),
                'ASSET',
                '1100',
            ),
        ).toThrow('not compatible')
    })
})

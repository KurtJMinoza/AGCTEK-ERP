import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Patch,
    Post,
    Query,
} from '@nestjs/common'
import { CurrentUser, type AuthRequestUser } from '../auth/auth.decorator'
import { RequirePermission } from '../permissions/permission.guard'
import { ExtPlatformTransactionService } from './ext-platform-transaction.service'
import { SdExtPlatformFinanceService } from './sd-ext-platform-finance.service'
import { SdExtPlatformSettlementService } from './sd-ext-platform-settlement.service'
import { RecordExtPlatformSettlementDto } from './dto/ext-platform-settlement.dto'
import {
    CompleteExtPlatformOrderDto,
    ConfirmExtPlatformOrderDto,
    CreateExtPlatformTransactionDto,
    CreateSalesSourceDto,
    DeliverExtPlatformOrderDto,
    ExtPlatformStockQueryDto,
    ListExtPlatformTransactionsQueryDto,
    PreviewExtPlatformTransactionDto,
    ReconcileExtPlatformShipmentsDto,
    ReadyForDispatchExtPlatformOrderDto,
    RecordExtPlatformPickDto,
    ShipExtPlatformOrderDto,
    StartExtPlatformPackingDto,
    StartExtPlatformPickingDto,
    UpdateExtPlatformTransactionDto,
    UpdateExtPlatformTransactionStatusDto,
    UpdateSalesSourceDto,
    VerifyExtPlatformPackingDto,
    VoidExtPlatformTransactionDto,
} from './dto/ext-platform-transaction.dto'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'
import { ExternalPlatformConfigurationService } from './external-platform-configuration.service'
import { FicoAccountDeterminationRulesService } from '../fico/fico-account-determination-rules.service'
import { FicoCompanyAccessService } from '../fico/fico-company-access.service'
import { EXTERNAL_PLATFORM_FEE_DETERMINATION_KEYS } from './external-platform-configuration.constants'
import { ReverseJournalEntryDto } from '../fico/dto/fico.dto'
import {
    CreateExternalPlatformShopDto,
    UpdateExternalPlatformShopDto,
    BulkExternalPlatformFeeRulesDto,
    BulkExternalPlatformShopPriceDto,
    CreateExternalPlatformShopPriceDto,
    ApplyExternalPlatformPricingTemplateDto,
    ListExternalPlatformPricingTemplatesQueryDto,
    ExternalPlatformFeePreviewDto,
    ListExternalPlatformFeeRulesQueryDto,
    ListExternalPlatformShopPricesQueryDto,
    PreviewExternalPlatformPricingTemplateDto,
    SaveExternalPlatformPricingTemplateDto,
    UpdateExternalPlatformShopPriceDto,
    UpdateExternalPlatformPricingTemplateStatusDto,
} from './dto/external-platform-configuration.dto'

@Controller(['sd/ext-platform', 'mm/warehouse/ext-platform'])
export class ExtPlatformTransactionController {
    constructor(
        private readonly service: ExtPlatformTransactionService,
        private readonly pricing: ExternalPlatformPricingService,
        private readonly finance: SdExtPlatformFinanceService,
        private readonly settlement: SdExtPlatformSettlementService,
        private readonly platformConfiguration: ExternalPlatformConfigurationService,
        private readonly ficoAccountRules: FicoAccountDeterminationRulesService,
        private readonly companyAccess: FicoCompanyAccessService,
    ) {}

    // ── Sales Sources ────────────────────────────────────────────

    @Get('sources')
    @RequirePermission('sd.ext-platform-sales', 'read')
    listSources() {
        return this.service.listSalesSources()
    }

    @Post('sources')
    @RequirePermission('sd.ext-platform-sales', 'create')
    createSource(@Body() dto: CreateSalesSourceDto) {
        return this.service.createSalesSource(dto)
    }

    @Patch('sources/:id')
    @RequirePermission('sd.ext-platform-sales', 'update')
    updateSource(@Param('id') id: string, @Body() dto: UpdateSalesSourceDto) {
        return this.service.updateSalesSource(id, dto)
    }

    @Delete('sources/:id')
    @RequirePermission('sd.ext-platform-sales', 'delete')
    deleteSource(@Param('id') id: string) {
        return this.service.deleteSalesSource(id)
    }

    @Get('shops')
    @RequirePermission('sd.pricing-conditions', 'read')
    listShops(
        @Query('salesSourceId') salesSourceId?: string,
        @Query('companyId') companyId?: string,
    ) {
        return this.platformConfiguration.listShops(salesSourceId, companyId)
    }

    @Post('sources/:salesSourceId/shops')
    @RequirePermission('sd.pricing-conditions', 'create')
    createShop(
        @Param('salesSourceId') salesSourceId: string,
        @Body() dto: CreateExternalPlatformShopDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.createShop(
            salesSourceId,
            dto,
            user?.id,
        )
    }

    @Patch('shops/:id')
    @RequirePermission('sd.pricing-conditions', 'update')
    updateShop(
        @Param('id') id: string,
        @Body() dto: UpdateExternalPlatformShopDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.updateShop(id, dto, user?.id)
    }

    @Delete('shops/:id')
    @RequirePermission('sd.pricing-conditions', 'delete')
    deleteShop(@Param('id') id: string) {
        return this.platformConfiguration.deleteShop(id)
    }

    @Get('pricing-fee-templates')
    @RequirePermission('sd.pricing-conditions', 'read')
    async listPricingTemplates(@Query() query: ListExternalPlatformPricingTemplatesQueryDto, @CurrentUser() user: AuthRequestUser) {
        if (query.companyId) {
            await this.companyAccess.assertAccess(user, query.companyId)
            return this.platformConfiguration.listPricingTemplates(query)
        }
        const accessible = await this.companyAccess.accessibleCompanyIds(user)
        return this.platformConfiguration.listPricingTemplates(query, accessible)
    }

    @Post('pricing-fee-templates')
    @RequirePermission('sd.pricing-conditions', 'create')
    async savePricingTemplate(@Body() dto: SaveExternalPlatformPricingTemplateDto, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, dto.companyId)
        return this.platformConfiguration.savePricingTemplate(undefined, dto, user?.id)
    }

    @Patch('pricing-fee-templates/:id')
    @RequirePermission('sd.pricing-conditions', 'update')
    async updatePricingTemplate(@Param('id') id: string, @Body() dto: SaveExternalPlatformPricingTemplateDto, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, dto.companyId)
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.savePricingTemplate(id, dto, user?.id)
    }

    @Post('pricing-fee-templates/:id/duplicate')
    @RequirePermission('sd.pricing-conditions', 'create')
    async duplicatePricingTemplate(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.duplicatePricingTemplate(id, user?.id)
    }

    @Patch('pricing-fee-templates/:id/status')
    @RequirePermission('sd.pricing-conditions', 'update')
    async updatePricingTemplateStatus(@Param('id') id: string, @Body() dto: UpdateExternalPlatformPricingTemplateStatusDto, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.updatePricingTemplateStatus(id, dto, user?.id)
    }

    @Get('pricing-fee-templates/:id/versions')
    @RequirePermission('sd.pricing-conditions', 'read')
    async listPricingTemplateVersions(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.listPricingTemplateVersions(id)
    }

    @Post('pricing-fee-templates/:id/preview')
    @RequirePermission('sd.pricing-conditions', 'read')
    async previewPricingTemplateApplication(@Param('id') id: string, @Body() dto: PreviewExternalPlatformPricingTemplateDto, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, dto.companyId)
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.previewPricingTemplateApplication({ ...dto, templateId: id })
    }

    @Post('pricing-fee-templates/:id/apply')
    @RequirePermission('sd.pricing-conditions', 'update')
    async applyPricingTemplate(@Param('id') id: string, @Body() dto: ApplyExternalPlatformPricingTemplateDto, @CurrentUser() user: AuthRequestUser) {
        await this.companyAccess.assertAccess(user, dto.companyId)
        await this.companyAccess.assertAccess(user, await this.platformConfiguration.pricingTemplateCompanyId(id))
        return this.platformConfiguration.applyPricingTemplate(id, dto, user?.id)
    }

    @Get('fee-rules')
    @RequirePermission('sd.pricing-conditions', 'read')
    listFeeRules(@Query() query: ListExternalPlatformFeeRulesQueryDto) {
        return this.platformConfiguration.listFeeRules(query)
    }

    @Get('fee-account-options')
    @RequirePermission('sd.pricing-conditions', 'read')
    async feeAccountOptions(
        @Query('companyId') companyId: string,
        @Query('salesSourceId') salesSourceId: string,
        @Query('shopId') shopId: string | undefined,
        @CurrentUser() user: AuthRequestUser,
    ) {
        if (!companyId) return { companyId: null, accounts: {}, marketplaceReceivable: null }
        const keys = [
            'BANK_CHARGES',
            'PAYMENT_CLEARING',
            'INPUT_TAX',
            'WITHHOLDING_RECEIVABLE',
            ...new Set(Object.values(EXTERNAL_PLATFORM_FEE_DETERMINATION_KEYS)),
        ]
        const determined = await Promise.all(
            keys.map(async (transactionKeyCode) => [
                transactionKeyCode,
                await this.ficoAccountRules.listEligibleGlAccounts(
                    companyId,
                    user,
                    { transactionKeyCode },
                ),
            ] as const),
        )
        const options = Object.fromEntries(determined)
        const accounts = {
            ...Object.fromEntries(
                [...new Set(Object.values(EXTERNAL_PLATFORM_FEE_DETERMINATION_KEYS))].map((key) => [
                    key,
                    (options[key] ?? []).filter((account) =>
                        account.accountType === 'EXPENSE' && !account.isReconciliationAccount,
                    ),
                ]),
            ),
            BANK_CHARGES: (options.BANK_CHARGES ?? []).filter((account) =>
                account.accountType === 'EXPENSE' &&
                !/(^|[_ -])COGS($|[_ -])|INVENTORY.*(WRITE.?OFF|SHRINK|LOSS)|(WRITE.?OFF|SHRINK|LOSS).*INVENTORY/i.test(account.accountGroupCode),
            ),
            PAYMENT_CLEARING: (options.PAYMENT_CLEARING ?? []).filter((account) =>
                ['ASSET', 'LIABILITY'].includes(account.accountType) && !account.isReconciliationAccount,
            ),
            FEES_PAYABLE: (options.PAYMENT_CLEARING ?? []).filter((account) =>
                account.accountType === 'LIABILITY' && !account.isReconciliationAccount,
            ),
            INPUT_TAX: (options.INPUT_TAX ?? []).filter((account) => account.accountType === 'ASSET' && !account.isReconciliationAccount),
            WITHHOLDING_RECEIVABLE: (options.WITHHOLDING_RECEIVABLE ?? []).filter((account) => account.accountType === 'ASSET' && !account.isReconciliationAccount),
        }
        const marketplaceReceivable = salesSourceId
            ? await this.platformConfiguration.resolveMarketplaceFeeReceivable(companyId, salesSourceId, shopId)
            : null
        return { companyId, accounts, marketplaceReceivable }
    }

    @Get('fee-tax-options')
    @RequirePermission('sd.pricing-conditions', 'read')
    async feeTaxOptions(
        @Query('companyId') companyId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        if (!companyId) return []
        await this.ficoAccountRules.listEligibleGlAccounts(companyId, user, {
            transactionKeyCode: 'INPUT_TAX',
        })
        return this.platformConfiguration.listFeeTaxCodes(companyId)
    }

    @Post('fee-rules/bulk')
    @RequirePermission('sd.pricing-conditions', 'update')
    bulkFeeRules(
        @Body() dto: BulkExternalPlatformFeeRulesDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.bulkSaveFeeRules(dto, user?.id)
    }

    @Post('fee-rules/preview')
    @RequirePermission('sd.pricing-conditions', 'read')
    previewFeeRules(@Body() dto: ExternalPlatformFeePreviewDto) {
        return this.platformConfiguration.previewFeeRules(dto)
    }

    @Delete('fee-rules/:id')
    @RequirePermission('sd.pricing-conditions', 'delete')
    deleteFeeRule(
        @Param('id') id: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.deleteFeeRule(id, user?.id)
    }

    @Get('shop-prices')
    @RequirePermission('sd.pricing-conditions', 'read')
    listShopPrices(@Query() query: ListExternalPlatformShopPricesQueryDto) {
        return this.platformConfiguration.listShopPrices(query)
    }

    @Post('shop-prices')
    @RequirePermission('sd.pricing-conditions', 'create')
    createShopPrice(
        @Body() dto: CreateExternalPlatformShopPriceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.createShopPrice(dto, user?.id)
    }

    @Post('shop-prices/bulk')
    @RequirePermission('sd.pricing-conditions', 'update')
    bulkShopPrices(
        @Body() dto: BulkExternalPlatformShopPriceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.bulkSaveShopPrices(dto, user?.id)
    }

    @Patch('shop-prices/:id')
    @RequirePermission('sd.pricing-conditions', 'update')
    updateShopPrice(
        @Param('id') id: string,
        @Body() dto: UpdateExternalPlatformShopPriceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.updateShopPrice(id, dto, user?.id)
    }

    @Delete('shop-prices/:id')
    @RequirePermission('sd.pricing-conditions', 'delete')
    deleteShopPrice(
        @Param('id') id: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.platformConfiguration.deleteShopPrice(id, user?.id)
    }

    // ── Transactions ─────────────────────────────────────────────

    @Get('transactions')
    @RequirePermission(
        [
            'sd.ext-platform-sales',
            'mm.warehouse-management.picking',
            'mm.warehouse-management.packing',
        ],
        'read',
    )
    list(@Query() query: ListExtPlatformTransactionsQueryDto) {
        return this.service.list(query)
    }

    @Get('transactions/report-summary')
    @RequirePermission('sd.ext-platform-sales', 'read')
    reportSummary(@Query() query: ListExtPlatformTransactionsQueryDto) {
        return this.service.reportSummary(query)
    }

    @Post('stock')
    @RequirePermission('sd.ext-platform-sales', 'create')
    stock(@Body() dto: ExtPlatformStockQueryDto) {
        return this.service.stockFor(dto.items, {
            companyId: dto.companyId,
            branchId: dto.branchId,
            warehouseId: dto.warehouseId,
        })
    }

    @Post('transactions/preview')
    @RequirePermission('sd.ext-platform-sales', 'create')
    preview(
        @Body() dto: PreviewExtPlatformTransactionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.preview(dto, user)
    }

    @Get('transactions/:id')
    @RequirePermission(
        [
            'sd.ext-platform-sales',
            'mm.warehouse-management.picking',
            'mm.warehouse-management.packing',
        ],
        'read',
    )
    findById(@Param('id') id: string) {
        return this.service.findById(id)
    }

    @Get('transactions/:id/accounting')
    @RequirePermission(
        ['sd.ext-platform-sales', 'fico.journal-entries'],
        'read',
    )
    accountingSnapshot(
        @Param('id') id: string,
        @Query('companyId') companyId?: string,
    ) {
        return this.finance.getAccountingForTransaction(id, companyId)
    }

    @Post('transactions/:id/accounting/retry')
    @RequirePermission(
        ['sd.ext-platform-sales', 'fico.journal-entries'],
        'update',
    )
    retryAccounting(
        @Param('id') id: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.finance.retryAccounting(id, user)
    }

    @Post('transactions/:id/fees/:snapshotId/reverse')
    @RequirePermission('fico.journal-reversal', 'create')
    reverseFeeAccounting(
        @Param('id') id: string,
        @Param('snapshotId') snapshotId: string,
        @Body() dto: ReverseJournalEntryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.finance.reverseFeeAccounting(id, snapshotId, dto, user)
    }

    @Post('transactions/:id/settlement')
    @RequirePermission('sd.ext-platform-sales', 'update')
    recordSettlement(
        @Param('id') id: string,
        @Body() dto: RecordExtPlatformSettlementDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.settlement.recordSettlement(id, dto, user)
    }

    @Get('transactions/:id/settlement-accounts')
    @RequirePermission('sd.ext-platform-sales', 'read')
    listSettlementAccounts(
        @Param('id') id: string,
        @Query('companyId') companyId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.settlement.listSettlementAccounts(id, companyId, user)
    }

    @Post('transactions/:id/settlements/:settlementId/reverse')
    @RequirePermission('fico.journal-reversal', 'create')
    reverseSettlement(
        @Param('id') id: string,
        @Param('settlementId') settlementId: string,
        @Body() dto: ReverseJournalEntryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.settlement.reverseSettlement(id, settlementId, dto, user)
    }

    // ── Marketplace payout settlements / reconciliation ─────────────────────

    @Post('transactions')
    @RequirePermission('sd.ext-platform-sales', 'create')
    create(
        @Body() dto: CreateExtPlatformTransactionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.create(dto, user)
    }

    @Patch('transactions/:id')
    @RequirePermission('sd.ext-platform-sales', 'update')
    update(
        @Param('id') id: string,
        @Body() dto: UpdateExtPlatformTransactionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.update(id, dto, user)
    }

    @Patch('transactions/:id/status')
    @RequirePermission('sd.ext-platform-sales', 'update')
    updateStatus(
        @Param('id') id: string,
        @Body() dto: UpdateExtPlatformTransactionStatusDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.updateStatus(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/reconcile-mm')
    @RequirePermission(
        [
            'sd.ext-platform-sales',
            'mm.warehouse-management.picking',
            'mm.warehouse-management.packing',
        ],
        'update',
    )
    reconcileMm(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.service.reconcileMmFulfillment(
            id,
            user?.id ?? user?.userName,
        )
    }

    @Post('transactions/reconcile-shipments')
    @RequirePermission('sd.ext-platform-sales', 'update')
    reconcileShipments(
        @Body() dto: ReconcileExtPlatformShipmentsDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.reconcileExternalPlatformShipments(dto, user)
    }

    @Get('transactions/:id/history')
    @RequirePermission(
        [
            'sd.ext-platform-sales',
            'mm.warehouse-management.picking',
            'mm.warehouse-management.packing',
        ],
        'read',
    )
    statusHistory(@Param('id') id: string) {
        return this.service.getStatusHistory(id)
    }

    @Post('transactions/:id/confirm')
    @RequirePermission('sd.ext-platform-sales', 'update')
    confirmOrder(
        @Param('id') id: string,
        @Body() dto: ConfirmExtPlatformOrderDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.confirmOrder(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/start-picking')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.picking'],
        'update',
    )
    startPicking(
        @Param('id') id: string,
        @Body() dto: StartExtPlatformPickingDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.startPicking(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/record-pick')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.picking'],
        'update',
    )
    recordPick(
        @Param('id') id: string,
        @Body() dto: RecordExtPlatformPickDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.recordPick(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/start-packing')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.packing'],
        'update',
    )
    startPacking(
        @Param('id') id: string,
        @Body() dto: StartExtPlatformPackingDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.startPacking(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/verify-packing')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.packing'],
        'update',
    )
    verifyPacking(
        @Param('id') id: string,
        @Body() dto: VerifyExtPlatformPackingDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.verifyPacking(id, dto, user?.id ?? user?.userName)
    }

    /**
     * Completes MM packing, releases the package to SCM and marks it ready for
     * dispatch directly from External Platform Sales. No stock is posted.
     */
    @Post('transactions/:id/ready-for-dispatch')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.packing'],
        'update',
    )
    readyForDispatch(
        @Param('id') id: string,
        @Body() dto: ReadyForDispatchExtPlatformOrderDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.readyForDispatch(
            id,
            dto,
            user?.id ?? user?.userName,
        )
    }

    @Post('transactions/:id/ship')
    @RequirePermission(
        ['sd.ext-platform-sales', 'mm.warehouse-management.packing'],
        'update',
    )
    shipOrder(
        @Param('id') id: string,
        @Body() dto: ShipExtPlatformOrderDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.shipOrder(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/deliver')
    @RequirePermission('sd.ext-platform-sales', 'update')
    deliverOrder(
        @Param('id') id: string,
        @Body() dto: DeliverExtPlatformOrderDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.deliverOrder(id, dto, user?.id ?? user?.userName)
    }

    @Post('transactions/:id/complete')
    @RequirePermission('sd.ext-platform-sales', 'update')
    completeOrder(
        @Param('id') id: string,
        @Body() dto: CompleteExtPlatformOrderDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.completeOrder(id, dto, user?.id ?? user?.userName)
    }

    /** Voids a confirmed / approved sale with a required reason; an approved company-owned sale returns its stock. */
    @Post('transactions/:id/void')
    @RequirePermission('sd.ext-platform-sales', 'update')
    void(
        @Param('id') id: string,
        @Body() dto: VoidExtPlatformTransactionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.service.voidTransaction(id, dto, user?.id ?? user?.userName)
    }

    @Delete('transactions/:id')
    @RequirePermission('sd.ext-platform-sales', 'delete')
    remove(@Param('id') id: string) {
        return this.service.delete(id)
    }
}

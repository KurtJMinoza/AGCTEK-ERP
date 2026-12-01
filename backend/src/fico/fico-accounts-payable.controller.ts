import { Body, Controller, Get, Param, Post, Put, Query, Res, StreamableFile } from '@nestjs/common'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { CurrentUser } from '../auth/auth.decorator'
import { RequirePermission } from '../permissions/permission.guard'
import {
    CreateFicoApAdjustmentDto,
    CreateFicoApClearingDto,
    CreateFicoApDirectInvoiceDto,
    CreateFicoApHistoricalBalanceDto,
    CreateFicoApHistoricalMigrationRunDto,
    CreateFicoApPaymentDto,
    MatchApPaymentBankStatementDto,
    ChangeFicoApDueDateDto,
    FicoApDashboardQueryDto,
    FicoApClearingQueryDto,
    FicoApCompanyQueryDto,
    FicoApDocumentQueryDto,
    FicoApOpenItemQueryDto,
    FicoApPaymentQueryDto,
    FicoApStatementQueryDto,
    ReverseFicoApDocumentDto,
    SetFicoApPaymentBlockDto,
    UploadFicoApDocumentAttachmentDto,
    UpsertSupplierBankApprovalDto,
    UpsertSupplierCompanyAccountDto,
} from './dto/fico-accounts-payable.dto'
import {
    CancelFicoApPaymentProposalDto,
    CreateFicoApPaymentProposalDto,
    FicoApPaymentProposalListQueryDto,
    RejectFicoApPaymentProposalDto,
    UpdateFicoApPaymentProposalLinesDto,
} from './dto/fico-ap-payment-proposal.dto'
import { FicoAccountsPayableService } from './fico-accounts-payable.service'
import { FicoApPaymentProposalService } from './fico-ap-payment-proposal.service'
import { FicoApPaymentVoucherService } from './fico-ap-payment-voucher.service'
import { FicoApDocumentAttachmentService } from './fico-ap-document-attachment.service'
import { FicoTreasurySettlementService } from './fico-treasury-settlement.service'

@Controller('fico/accounts-payable')
export class FicoAccountsPayableController {
    constructor(
        private readonly accountsPayable: FicoAccountsPayableService,
        private readonly paymentProposals: FicoApPaymentProposalService,
        private readonly paymentVouchers: FicoApPaymentVoucherService,
        private readonly documentAttachments: FicoApDocumentAttachmentService,
        private readonly treasurySettlements: FicoTreasurySettlementService,
    ) {}

    @Get('reference-data')
    @RequirePermission('fico.accounts-payable', 'read')
    referenceData(
        @Query('companyId') companyId: string,
        @Query('supplierId') supplierId: string | undefined,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getReferenceData(companyId, supplierId, user)
    }

    @Get('open-items')
    @RequirePermission('fico.accounts-payable', 'read')
    listOpenItems(
        @Query() query: FicoApOpenItemQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.listOpenItems(query, user)
    }

    @Get('open-items/:id/clearing-history')
    @RequirePermission('fico.accounts-payable', 'read')
    getOpenItemClearingHistory(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getOpenItemClearingHistory(
            id,
            query.companyId,
            user,
        )
    }

    @Get('dashboard')
    @RequirePermission('fico.accounts-payable', 'read')
    getDashboard(
        @Query() query: FicoApDashboardQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getDashboard(query, user)
    }

    @Get('payment-proposals/preview')
    @RequirePermission('fico.accounts-payable', 'read')
    previewPaymentProposals(
        @Query('companyId') companyId: string,
        @Query('asOfDate') asOfDate: string | undefined,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getPaymentProposals(companyId, asOfDate, user)
    }

    @Get('payment-proposals')
    @RequirePermission('fico.accounts-payable', 'read')
    listPaymentProposals(
        @Query() query: FicoApPaymentProposalListQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.list(query, user)
    }

    @Get('payment-proposals/:id')
    @RequirePermission('fico.accounts-payable', 'read')
    getPaymentProposal(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.get(id, query.companyId, user)
    }

    @Post('payment-proposals')
    @RequirePermission('fico.accounts-payable', 'create')
    createPaymentProposal(
        @Body() dto: CreateFicoApPaymentProposalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.create(dto, user)
    }

    @Post('payment-proposals/:id/generate')
    @RequirePermission('fico.accounts-payable', 'create')
    generatePaymentProposal(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.generate(id, dto.companyId, user)
    }

    @Put('payment-proposals/:id/lines')
    @RequirePermission('fico.accounts-payable', 'update')
    updatePaymentProposalLines(
        @Param('id') id: string,
        @Body() dto: UpdateFicoApPaymentProposalLinesDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.updateLines(id, dto, user)
    }

    @Post('payment-proposals/:id/submit')
    @RequirePermission('fico.accounts-payable', 'update')
    submitPaymentProposal(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.submit(id, dto.companyId, user)
    }

    @Post('payment-proposals/:id/approve')
    @RequirePermission('fico.accounts-payable', 'update')
    approvePaymentProposal(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.approve(id, dto.companyId, user)
    }

    @Post('payment-proposals/:id/reject')
    @RequirePermission('fico.accounts-payable', 'update')
    rejectPaymentProposal(
        @Param('id') id: string,
        @Body() dto: RejectFicoApPaymentProposalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.reject(id, dto, user)
    }

    @Post('payment-proposals/:id/cancel')
    @RequirePermission('fico.accounts-payable', 'update')
    cancelPaymentProposal(
        @Param('id') id: string,
        @Body() dto: CancelFicoApPaymentProposalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.cancel(id, dto, user)
    }

    @Post('payment-proposals/:id/expire')
    @RequirePermission('fico.accounts-payable', 'update')
    expirePaymentProposal(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.expire(id, dto.companyId, user)
    }

    @Post('payment-proposals/:id/convert')
    @RequirePermission('fico.accounts-payable', 'create')
    convertPaymentProposal(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentProposals.convert(id, dto.companyId, user)
    }

    @Get('aging')
    @RequirePermission('fico.accounts-payable', 'read')
    getAging(
        @Query('companyId') companyId: string,
        @Query('asOfDate') asOfDate: string | undefined,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getAging(companyId, asOfDate, user)
    }

    @Get('reconciliation')
    @RequirePermission('fico.accounts-payable', 'read')
    reconcile(
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.reconcileToGeneralLedger(query.companyId, user)
    }

    @Get('grir-reconciliation')
    @RequirePermission('fico.accounts-payable', 'read')
    grirReconcile(
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getGrIrReconciliation(query.companyId, user)
    }

    @Get('documents')
    @RequirePermission('fico.accounts-payable', 'read')
    listDocuments(
        @Query() query: FicoApDocumentQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.listDocuments(query, user)
    }

    @Get('documents/:id')
    @RequirePermission('fico.accounts-payable', 'read')
    getDocument(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getDocument(id, query.companyId, user)
    }

    @Post('documents/:id/change-due-date')
    @RequirePermission('fico.accounts-payable', 'update')
    changeDueDate(
        @Param('id') id: string,
        @Body() dto: ChangeFicoApDueDateDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.changeDueDate(id, dto, user)
    }

    @Get('payments')
    @RequirePermission('fico.accounts-payable', 'read')
    listPayments(
        @Query() query: FicoApPaymentQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.listPayments(query, user)
    }

    @Get('clearings')
    @RequirePermission('fico.accounts-payable', 'read')
    listClearings(
        @Query() query: FicoApClearingQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.listClearings(query, user)
    }

    @Get('historical-migrations')
    @RequirePermission('fico.accounts-payable', 'read')
    listHistoricalMigrations(
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.listHistoricalMigrationRuns(query.companyId, user)
    }

    @Post('open-items/:id/payment-block')
    @RequirePermission('fico.accounts-payable', 'update')
    setPaymentBlock(
        @Param('id') id: string,
        @Body() dto: SetFicoApPaymentBlockDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.setOpenItemPaymentBlock(id, dto, user)
    }

    @Get('supplier-statement')
    @RequirePermission('fico.accounts-payable', 'read')
    supplierStatement(
        @Query() query: FicoApStatementQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getSupplierStatement(query, user)
    }

    @Get('supplier-audit')
    @RequirePermission('fico.accounts-payable', 'read')
    supplierAudit(
        @Query('companyId') companyId: string,
        @Query('supplierId') supplierId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getSupplierAudit(supplierId, companyId, user)
    }

    @Get('supplier-accounts/:supplierId')
    @RequirePermission('fico.accounts-payable', 'read')
    getSupplierCompanyAccount(
        @Param('supplierId') supplierId: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.getSupplierCompanyAccount(
            supplierId,
            query.companyId,
            user,
        )
    }

    @Put('supplier-accounts/:supplierId')
    @RequirePermission('fico.accounts-payable', 'update')
    upsertSupplierCompanyAccount(
        @Param('supplierId') supplierId: string,
        @Body() dto: UpsertSupplierCompanyAccountDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.upsertSupplierCompanyAccount(supplierId, dto, user)
    }

    @Put('supplier-accounts/:supplierId/bank-approvals/:bankAccountId')
    @RequirePermission('fico.accounts-payable', 'update')
    upsertSupplierBankApproval(
        @Param('supplierId') supplierId: string,
        @Param('bankAccountId') bankAccountId: string,
        @Body() dto: UpsertSupplierBankApprovalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.upsertSupplierBankApproval(
            supplierId,
            bankAccountId,
            dto,
            user,
        )
    }

    @Post('payments')
    @RequirePermission('fico.accounts-payable', 'create')
    postPayment(
        @Body() dto: CreateFicoApPaymentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.postPayment(dto, user)
    }

    @Post('payments/:id/submit')
    @RequirePermission('fico.accounts-payable', 'update')
    submitPayment(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.submitPayment(id, dto.companyId, user)
    }

    @Post('payments/:id/approve')
    @RequirePermission('fico.accounts-payable', 'update')
    approvePayment(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.approvePayment(id, dto.companyId, user)
    }

    @Post('payments/:id/cancel')
    @RequirePermission('fico.accounts-payable', 'update')
    cancelPayment(
        @Param('id') id: string,
        @Body() dto: ReverseFicoApDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.cancelPayment(id, dto.companyId, dto.reason, user)
    }

    @Post('payments/:id/post')
    @RequirePermission('fico.accounts-payable', 'create')
    postApprovedPayment(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.postApprovedPayment(id, dto.companyId, user)
    }

    @Post('payments/:id/bank-reconcile')
    @RequirePermission('fico.accounts-payable', 'update')
    reconcilePaymentBank(
        @Param('id') id: string,
        @Body() dto: MatchApPaymentBankStatementDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.treasurySettlements.matchApPaymentBankStatement(
            {
                companyId: dto.companyId,
                paymentId: id,
                bankStatementLineId: dto.bankStatementLineId,
                treasuryAccountId: dto.treasuryAccountId,
            },
            user,
        )
    }

    @Get('payments/:id/voucher')
    @RequirePermission('fico.accounts-payable', 'read')
    async paymentVoucher(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
        @Res({ passthrough: true }) res: { set: (headers: Record<string, string>) => void },
    ) {
        const pdf = await this.paymentVouchers.renderPdf(id, query.companyId, user)
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="payment-voucher-${id}.pdf"`,
        })
        return new StreamableFile(pdf)
    }

    @Get('adjustment-reasons')
    @RequirePermission('fico.accounts-payable', 'read')
    listAdjustmentReasons(@Query('documentType') documentType?: string) {
        return this.accountsPayable.listAdjustmentReasons(documentType)
    }

    @Post('documents/preview')
    @RequirePermission('fico.accounts-payable', 'read')
    previewAdjustment(
        @Body() dto: CreateFicoApAdjustmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.previewApAdjustment(dto, user)
    }

    @Post('documents')
    @RequirePermission('fico.accounts-payable', 'create')
    postAdjustment(
        @Body() dto: CreateFicoApAdjustmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.postAdjustment(dto, user)
    }

    @Get('documents/:id/attachments')
    @RequirePermission('fico.accounts-payable', 'read')
    listDocumentAttachments(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.documentAttachments.list(id, query.companyId, user)
    }

    @Post('documents/:id/attachments')
    @RequirePermission('fico.accounts-payable', 'update')
    uploadDocumentAttachment(
        @Param('id') id: string,
        @Query() query: FicoApCompanyQueryDto,
        @Body() dto: UploadFicoApDocumentAttachmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.documentAttachments.upload(id, query.companyId, dto, user)
    }

    @Post('supplier-invoices/preview')
    @RequirePermission('fico.accounts-payable', 'read')
    previewDirectSupplierInvoice(
        @Body() dto: CreateFicoApDirectInvoiceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.previewDirectSupplierInvoice(dto, user)
    }

    @Post('supplier-invoices')
    @RequirePermission('fico.accounts-payable', 'create')
    postDirectSupplierInvoice(
        @Body() dto: CreateFicoApDirectInvoiceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.postDirectSupplierInvoice(dto, user)
    }

    @Post('clearings')
    @RequirePermission('fico.accounts-payable', 'create')
    postClearing(
        @Body() dto: CreateFicoApClearingDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.postClearing(dto, user)
    }

    @Post('clearings/:id/reverse')
    @RequirePermission('fico.accounts-payable', 'update')
    reverseClearing(
        @Param('id') id: string,
        @Body() dto: ReverseFicoApDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.reverseClearing(id, dto, user)
    }

    @Post('clearings/:id/reset')
    @RequirePermission('fico.accounts-payable', 'update')
    resetClearing(
        @Param('id') id: string,
        @Body() dto: ReverseFicoApDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.resetClearing(id, dto, user)
    }

    @Post('historical-migrations')
    @RequirePermission('fico.accounts-payable', 'create')
    createHistoricalMigration(
        @Body() dto: CreateFicoApHistoricalMigrationRunDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.createHistoricalMigrationRun(dto, user)
    }

    @Post('historical-migrations/:id/approve')
    @RequirePermission('fico.accounts-payable', 'update')
    approveHistoricalMigration(
        @Param('id') id: string,
        @Body() dto: FicoApCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.approveHistoricalMigrationRun(id, dto.companyId, user)
    }

    @Post('historical-migrations/:id/balances')
    @RequirePermission('fico.accounts-payable', 'create')
    migrateHistoricalBalance(
        @Param('id') id: string,
        @Body() dto: CreateFicoApHistoricalBalanceDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.migrateHistoricalBalance(id, dto, user)
    }

    @Post('payments/:id/reverse')
    @RequirePermission('fico.accounts-payable', 'update')
    reversePayment(
        @Param('id') id: string,
        @Body() dto: ReverseFicoApDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.reversePayment(id, dto, user)
    }

    @Post('documents/:id/reverse')
    @RequirePermission('fico.accounts-payable', 'update')
    reverseDocument(
        @Param('id') id: string,
        @Body() dto: ReverseFicoApDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsPayable.reverseDocument(id, dto, user)
    }
}

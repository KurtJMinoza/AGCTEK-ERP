import {
    Body,
    Controller,
    Get,
    Param,
    Post,
    Put,
    Query,
    StreamableFile,
} from '@nestjs/common'
import type { AuthRequestUser } from '../auth/auth.decorator'
import { CurrentUser } from '../auth/auth.decorator'
import { RequirePermission } from '../permissions/permission.guard'
import {
    CreateFicoArAdjustmentDto,
    CreateFicoArClearingDto,
    CreateFicoArCollectionDto,
    FicoArAdjustmentReasonQueryDto,
    FicoArAgingQueryDto,
    FicoArClearingQueryDto,
    FicoArCollectionProposalQueryDto,
    FicoArCompanyQueryDto,
    FicoArCustomerAccountQueryDto,
    FicoArDashboardQueryDto,
    FicoArDocumentQueryDto,
    FicoArOpenItemQueryDto,
    FicoArPaymentQueryDto,
    GenerateFicoArCollectionProposalDto,
    ReverseFicoArDocumentDto,
    UpdateFicoArCollectionProposalDto,
    UploadFicoArDocumentAttachmentDto,
    UploadFicoArPaymentAttachmentDto,
    UpsertCustomerCompanyAccountDto,
} from './dto/fico-accounts-receivable.dto'
import { FicoAccountsReceivableService } from './fico-accounts-receivable.service'
import { FicoArCollectionProposalService } from './fico-ar-collection-proposal.service'
import { FicoArDocumentAttachmentService } from './fico-ar-document-attachment.service'
import { FicoArPaymentAttachmentService } from './fico-ar-payment-attachment.service'

@Controller('fico/accounts-receivable')
export class FicoAccountsReceivableController {
    constructor(
        private readonly accountsReceivable: FicoAccountsReceivableService,
        private readonly paymentAttachments: FicoArPaymentAttachmentService,
        private readonly documentAttachments: FicoArDocumentAttachmentService,
        private readonly collectionProposals: FicoArCollectionProposalService,
    ) {}

    @Get('dashboard')
    @RequirePermission('fico.accounts-receivable', 'read')
    getDashboard(
        @Query() query: FicoArDashboardQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getDashboard(query, user)
    }

    @Get('collection-reference')
    @RequirePermission('fico.accounts-receivable', 'read')
    getCollectionReference(
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getCollectionReference(query.companyId, user)
    }

    @Get('adjustment-reasons')
    @RequirePermission('fico.accounts-receivable', 'read')
    listAdjustmentReasons(@Query() query: FicoArAdjustmentReasonQueryDto) {
        return this.accountsReceivable.listAdjustmentReasons(query)
    }

    @Get('open-items')
    @RequirePermission('fico.accounts-receivable', 'read')
    listOpenItems(
        @Query() query: FicoArOpenItemQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.listOpenItems(query, user)
    }

    @Get('open-items/:id/clearing-history')
    @RequirePermission('fico.accounts-receivable', 'read')
    getOpenItemClearingHistory(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getOpenItemClearingHistory(
            id,
            query.companyId,
            user,
        )
    }

    @Get('payments')
    @RequirePermission('fico.accounts-receivable', 'read')
    listPayments(
        @Query() query: FicoArPaymentQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.listPayments(query, user)
    }

    @Get('payments/:id')
    @RequirePermission('fico.accounts-receivable', 'read')
    getPayment(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getPayment(id, query.companyId, user)
    }

    @Get('payments/:id/attachments')
    @RequirePermission('fico.accounts-receivable', 'read')
    listPaymentAttachments(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentAttachments.list(id, query.companyId, user)
    }

    @Get('payments/:paymentId/attachments/:attachmentId/download')
    @RequirePermission('fico.accounts-receivable', 'read')
    async downloadPaymentAttachment(
        @Param('paymentId') paymentId: string,
        @Param('attachmentId') attachmentId: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        const { row, stream } = await this.paymentAttachments.download(
            paymentId,
            attachmentId,
            query.companyId,
            user,
        )
        return new StreamableFile(stream, {
            type: row.mimeType ?? 'application/octet-stream',
            disposition: `attachment; filename="${row.fileName}"`,
        })
    }

    @Get('clearings')
    @RequirePermission('fico.accounts-receivable', 'read')
    listClearings(
        @Query() query: FicoArClearingQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.listClearings(query, user)
    }

    @Get('aging')
    @RequirePermission('fico.accounts-receivable', 'read')
    getAging(
        @Query() query: FicoArAgingQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getAging(query.companyId, query.asOfDate, user)
    }

    @Get('documents')
    @RequirePermission('fico.accounts-receivable', 'read')
    listDocuments(
        @Query() query: FicoArDocumentQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.listDocuments(query, user)
    }

    @Get('documents/:id')
    @RequirePermission('fico.accounts-receivable', 'read')
    getDocument(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getDocument(id, query.companyId, user)
    }

    @Get('reconciliation')
    @RequirePermission('fico.accounts-receivable', 'read')
    reconcile(
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.reconcileToGeneralLedger(query.companyId, user)
    }

    @Post('collections')
    @RequirePermission('fico.accounts-receivable', 'create')
    postCollection(
        @Body() dto: CreateFicoArCollectionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.postCollection(dto, user)
    }

    @Post('payments/:id/attachments')
    @RequirePermission('fico.accounts-receivable', 'create')
    uploadPaymentAttachment(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @Body() dto: UploadFicoArPaymentAttachmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentAttachments.upload(id, query.companyId, dto, user)
    }

    @Post('payments/:id/reverse')
    @RequirePermission('fico.accounts-receivable', 'update')
    reversePayment(
        @Param('id') id: string,
        @Body() dto: ReverseFicoArDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.reversePayment(id, dto, user)
    }

    @Post('documents')
    @RequirePermission('fico.accounts-receivable', 'create')
    postAdjustment(
        @Body() dto: CreateFicoArAdjustmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.postAdjustment(dto, user)
    }

    @Post('documents/:id/reverse')
    @RequirePermission('fico.accounts-receivable', 'update')
    reverseDocument(
        @Param('id') id: string,
        @Body() dto: ReverseFicoArDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.reverseDocument(id, dto, user)
    }

    @Get('documents/:id/attachments')
    @RequirePermission('fico.accounts-receivable', 'read')
    listDocumentAttachments(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.documentAttachments.list(id, query.companyId, user)
    }

    @Post('documents/:id/attachments')
    @RequirePermission('fico.accounts-receivable', 'create')
    uploadDocumentAttachment(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @Body() dto: UploadFicoArDocumentAttachmentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.documentAttachments.upload(id, query.companyId, dto, user)
    }

    @Get('documents/:documentId/attachments/:attachmentId/download')
    @RequirePermission('fico.accounts-receivable', 'read')
    async downloadDocumentAttachment(
        @Param('documentId') documentId: string,
        @Param('attachmentId') attachmentId: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        const { row, stream } = await this.documentAttachments.download(
            documentId,
            attachmentId,
            query.companyId,
            user,
        )
        return new StreamableFile(stream, {
            type: row.mimeType ?? 'application/octet-stream',
            disposition: `attachment; filename="${row.fileName}"`,
        })
    }

    @Post('clearings')
    @RequirePermission('fico.accounts-receivable', 'create')
    postClearing(
        @Body() dto: CreateFicoArClearingDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.postClearing(dto, user)
    }

    @Post('external-platform/:transactionId/reconcile-reversal')
    @RequirePermission('fico.accounts-receivable', 'update')
    reconcileExternalPlatformReversal(
        @Param('transactionId') transactionId: string,
        @Body() dto: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.reconcileExternalPlatformSalesReversal({
            companyId: dto.companyId,
            transactionId,
            user,
        })
    }

    @Post('clearings/:id/reverse')
    @RequirePermission('fico.accounts-receivable', 'update')
    reverseClearing(
        @Param('id') id: string,
        @Body() dto: ReverseFicoArDocumentDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.reverseClearing(id, dto, user)
    }

    @Get('customer-accounts')
    @RequirePermission('fico.accounts-receivable', 'read')
    listCustomerAccounts(
        @Query() query: FicoArCustomerAccountQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.listCustomerAccounts(query, user)
    }

    @Get('customer-accounts/:customerId')
    @RequirePermission('fico.accounts-receivable', 'read')
    getCustomerCompanyAccount(
        @Param('customerId') customerId: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.getCustomerCompanyAccount(
            customerId,
            query.companyId,
            user,
        )
    }

    @Put('customer-accounts/:customerId')
    @RequirePermission('fico.accounts-receivable', 'update')
    upsertCustomerCompanyAccount(
        @Param('customerId') customerId: string,
        @Body() dto: UpsertCustomerCompanyAccountDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.accountsReceivable.upsertCustomerCompanyAccount(customerId, dto, user)
    }

    @Get('collection-proposals')
    @RequirePermission('fico.accounts-receivable', 'read')
    listCollectionProposals(
        @Query() query: FicoArCollectionProposalQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.collectionProposals.list(query, user)
    }

    @Get('collection-proposals/:id')
    @RequirePermission('fico.accounts-receivable', 'read')
    getCollectionProposal(
        @Param('id') id: string,
        @Query() query: FicoArCompanyQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.collectionProposals.get(id, query.companyId, user)
    }

    @Post('collection-proposals/generate')
    @RequirePermission('fico.accounts-receivable', 'create')
    generateCollectionProposals(
        @Body() dto: GenerateFicoArCollectionProposalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.collectionProposals.generate(dto, user)
    }

    @Post('collection-proposals/:id')
    @RequirePermission('fico.accounts-receivable', 'update')
    updateCollectionProposal(
        @Param('id') id: string,
        @Body() dto: UpdateFicoArCollectionProposalDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.collectionProposals.update(id, dto, user)
    }
}

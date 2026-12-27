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
import { RequirePermission } from '../../permissions/permission.guard'
import { CurrentUser, type AuthRequestUser } from '../../auth/auth.decorator'
import { PosCheckoutService } from './pos-checkout.service'
import { PosCustomerService } from './pos-customer.service'
import { PosVoidService } from './pos-void.service'
import { PosSessionService } from './pos-session.service'
import { PosHoldService } from './pos-hold.service'
import { PosPaymentMethodService } from './pos-payment-method.service'
import { PosRefundService, type CreatePosRefundInput } from './pos-refund.service'
import { PosEmployeeService } from './pos-employee.service'
import { PosCollectionService, type CollectPaymentInput } from './pos-collection.service'
import { PosDepositService } from './pos-deposit.service'
import { PosAccountingService } from './pos-accounting.service'
import { PosPaymentCorrectionService } from './pos-payment-correction.service'
import {
    ClosePosSessionDto,
    HoldPosSaleDto,
    ListPosHoldsQueryDto,
    ListPosSessionsQueryDto,
    OpenPosSessionDto,
    SetPosSessionBusinessDateDto,
    CorrectPosTransactionDateDto,
    PosCheckoutDto,
    PosCustomerDto,
    PosCompleteDto,
    PosQuoteDto,
    PosVoidDto,
    PosPaymentCorrectionDto,
    PosDepositDto,
} from './dto/pos.dto'

/**
 * Retail POS terminal API: cashier shift, tendered checkout and held sales.
 *
 * SD owns the sale and its tenders; MM owns the stock movement the checkout
 * triggers.
 */
@Controller('sd/pos')
export class PosController {
    constructor(
        private readonly checkout: PosCheckoutService,
        private readonly sessions: PosSessionService,
        private readonly holds: PosHoldService,
        private readonly customers: PosCustomerService,
        private readonly voids: PosVoidService,
        private readonly paymentMethods: PosPaymentMethodService,
        private readonly refunds: PosRefundService,
        private readonly employees: PosEmployeeService,
        private readonly collections: PosCollectionService,
        private readonly deposits: PosDepositService,
        private readonly posAccounting: PosAccountingService,
        private readonly paymentCorrections: PosPaymentCorrectionService,
    ) {}

    @Get('orders/:id/accounting')
    @RequirePermission('sd.pos', 'read')
    getOrderAccounting(@Param('id') id: string) {
        return this.posAccounting.getSaleAccounting(id)
    }

  @Post('orders/:id/accounting/reconcile')
  @RequirePermission('sd.pos', 'update')
  reconcileOrderAccounting(
    @Param('id') id: string,
    @Query('dryRun') dryRun?: string,
  ) {
        return this.posAccounting.reconcileSaleAccountingById(
            id,
            dryRun !== 'false',
        )
    }

    @Post('deposits')
    @RequirePermission('sd.pos', 'update')
    recordCustomerDeposit(@Body() dto: PosDepositDto) {
        return this.deposits.recordDeposit(dto)
    }

    /** Search HR employees by name for salary-deduction checkout. */
    @Get('employees')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    searchEmployees(@Query('q') q?: string, @Query('limit') limit?: string) {
        return this.employees.search(q ?? '', limit ? Number(limit) : 20)
    }

    // ── Partial refunds ──

    @Post('orders/:id/refund')
    @RequirePermission('sd.pos', 'update')
    createRefund(@Param('id') id: string, @Body() dto: Omit<CreatePosRefundInput, 'salesOrderId'>) {
        return this.refunds.create({ ...dto, salesOrderId: id })
    }

    @Get('orders/:id/refunds')
    @RequirePermission('sd.pos', 'read')
    listRefunds(@Param('id') id: string) {
        return this.refunds.listForOrder(id)
    }

    // ── Receivables & Collections ──

    @Get('receivables')
    @RequirePermission('sd.pos', 'read')
    listReceivables(
        @Query('companyId') companyId: string,
        @Query('status') status?: string,
        @Query('search') search?: string,
        @Query('limit') limit?: string,
    ) {
        return this.collections.listReceivables({
            companyId,
            status,
            search,
            limit: limit ? Number(limit) : undefined,
        })
    }

    @Get('receivables/summary')
    @RequirePermission('sd.pos', 'read')
    receivablesSummary(@Query('companyId') companyId: string) {
        return this.collections.summary(companyId)
    }

    @Get('receivables/:id')
    @RequirePermission('sd.pos', 'read')
    getReceivable(@Param('id') id: string) {
        return this.collections.getReceivable(id)
    }

    @Post('orders/:id/collections')
    @RequirePermission('sd.pos', 'update')
    collectPayment(
        @Param('id') id: string,
        @Body() dto: Omit<CollectPaymentInput, 'salesOrderId'>,
    ) {
        return this.collections.collect({ ...dto, salesOrderId: id })
    }

    /** Verify a pending checkout tender and post it as an AR collection. */
    @Post('payments/:id/verify')
    @RequirePermission('sd.pos', 'update')
    verifyPendingPayment(
        @Param('id') id: string,
        @Body() dto: { verifiedBy?: string },
    ) {
        return this.collections.verifyPendingPayment(id, dto.verifiedBy)
    }

    @Get('collections/:id/receipt')
    @RequirePermission('sd.pos', 'read')
    collectionReceipt(@Param('id') id: string) {
        return this.collections.collectionReceipt(id)
    }

    // ── Payment methods ──

    @Get('payment-methods')
    listPaymentMethods(@Query('activeOnly') activeOnly?: string) {
        return this.paymentMethods.list(activeOnly === 'true')
    }

    @Post('payment-methods')
    @RequirePermission('sd.pos', 'create')
    createPaymentMethod(@Body() dto: Record<string, unknown>) {
        return this.paymentMethods.create(dto as Parameters<PosPaymentMethodService['create']>[0])
    }

    @Patch('payment-methods/:id')
    @RequirePermission('sd.pos', 'update')
    updatePaymentMethod(@Param('id') id: string, @Body() dto: Record<string, unknown>) {
        return this.paymentMethods.update(id, dto)
    }

    @Delete('payment-methods/:id')
    @RequirePermission('sd.pos', 'delete')
    deletePaymentMethod(@Param('id') id: string) {
        return this.paymentMethods.delete(id)
    }

    /** The POS sales of a branch (transaction history). */
    @Get('orders')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    listOrders(
        @Query('companyId') companyId?: string,
        @Query('branchId') branchId?: string,
        @Query('limit') limit?: string,
    ) {
        return this.checkout.listReceipts({
            companyId: companyId ?? null,
            branchId: branchId ?? null,
            limit: limit ? Number(limit) : undefined,
        })
    }

    /** The receipt of one sale (reprint). */
    @Get('orders/:id/receipt')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    orderReceipt(@Param('id') id: string) {
        return this.checkout.receiptFor(id)
    }

    /** Payroll collected an unpaid salary-deduction sale. */
    @Post('orders/:id/mark-salary-paid')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    markSalaryPaid(
        @Param('id') id: string,
        @Body() dto: PosCompleteDto,
    ) {
        return this.checkout.markSalaryDeductionPaid(
            id,
            dto.completedBy ?? null,
        )
    }

    /** Void a completed sale: the stock returns and the tenders are cancelled. */
    @Post('orders/:id/void')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    voidOrder(
        @Param('id') id: string,
        @Body() dto: PosVoidDto,
    ) {
        return this.voids.voidSale(id, dto)
    }

    /** Preview the balanced payment/AR reclassification before posting it. */
    @Post('orders/:id/payment-correction/preview')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    previewPaymentCorrection(
        @Param('id') id: string,
        @Body() dto: PosPaymentCorrectionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentCorrections.preview(id, dto, user)
    }

    /** Apply an authorized payment correction without changing posted revenue. */
    @Post('orders/:id/payment-correction')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    correctPayment(
        @Param('id') id: string,
        @Body() dto: PosPaymentCorrectionDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.paymentCorrections.apply(id, dto, user)
    }

    /** Finish a sale whose checkout stopped before the stock left the shelf. */
    @Post('orders/:id/complete')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    completePending(
        @Param('id') id: string,
        @Body() dto: PosCompleteDto,
    ) {
        return this.checkout.finalizeStagedOrder(
            id,
            dto.completedBy ?? null,
        )
    }

    /**
     * The Customer Master record of a name typed at the register: the existing
     * customer, or a new one created for a first-time buyer.
     */
    @Post('customers')
    @RequirePermission(['sd.pos', 'sd.customer-master'], 'create')
    createCustomer(@Body() dto: PosCustomerDto) {
        return this.customers.resolveByName(dto.name, dto.createdBy, {
            contactName: dto.contactName,
            email: dto.email,
            phone: dto.phone,
            customerAccountType: dto.customerAccountType,
            creditLimit: dto.creditLimit,
        })
    }

    /** Amount due of a running cart (server prices, discount and tax). */
    @Post('quote')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    quoteCart(
        @Body() dto: PosQuoteDto,
        @CurrentUser() user?: AuthRequestUser,
    ) {
        return this.checkout.quote(dto, user ?? null)
    }

    /** Complete a sale: capture the tenders, post the goods issue, receipt. */
    @Post('checkout')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'create')
    completeCheckout(
        @Body() dto: PosCheckoutDto,
        @CurrentUser() user?: AuthRequestUser,
    ) {
        return this.checkout.complete(dto, user ?? null)
    }

    /** Open the cashier shift of a register. */
    @Post('sessions')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'create')
    openSession(@Body() dto: OpenPosSessionDto) {
        return this.sessions.open(dto)
    }

    @Get('sessions')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    listSessions(@Query() query: ListPosSessionsQueryDto) {
        return this.sessions.list(query.companyId, {
            branchId: query.branchId,
            status: query.status,
        })
    }

    /** The shift currently open on a register (or on any register). */
    @Get('sessions/current')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    currentSession(
        @Query('companyId') companyId: string,
        @Query('branchId') branchId?: string,
        @Query('terminalCode') terminalCode?: string,
    ) {
        return this.sessions.current(companyId, branchId, terminalCode)
    }

    /** Money collected during a shift, per tender method. */
    @Get('sessions/:id/collections')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    sessionCollections(@Param('id') id: string) {
        return this.sessions.collections(id)
    }

    /** Close the shift: compare counted cash with the expected cash. */
    @Post('sessions/:id/close')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    closeSession(
        @Param('id') id: string,
        @Body() dto: ClosePosSessionDto,
    ) {
        return this.sessions.close(id, dto)
    }

    /**
     * Cashier transaction settings: set/clear the business date for new sales
     * in an open shift (backdating forgotten encodings).
     */
    @Patch('sessions/:id/business-date')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    setSessionBusinessDate(
        @Param('id') id: string,
        @Body() dto: SetPosSessionBusinessDateDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.sessions.setBusinessDate(id, {
            ...dto,
            setBy: dto.setBy ?? user?.id,
        })
    }

    /**
     * Supervisor correction of a completed POS receipt's commercial date,
     * cascading linked MM/FICO document dates where safe.
     */
    @Post('receipts/:id/correct-transaction-date')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'delete')
    correctTransactionDate(
        @Param('id') id: string,
        @Body() dto: CorrectPosTransactionDateDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.checkout.correctTransactionDate(id, {
            ...dto,
            supervisorUserId: dto.supervisorUserId || user?.id || '',
        })
    }

    /** Park the current cart while another customer is served. */
    @Post('holds')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'create')
    hold(@Body() dto: HoldPosSaleDto) {
        return this.holds.hold(dto)
    }

    @Get('holds')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'read')
    listHolds(@Query() query: ListPosHoldsQueryDto) {
        return this.holds.list(query.companyId, {
            branchId: query.branchId,
            status: query.status,
        })
    }

    @Post('holds/:id/resume')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    resumeHold(@Param('id') id: string) {
        return this.holds.resume(id)
    }

    @Post('holds/:id/discard')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'update')
    discardHold(@Param('id') id: string) {
        return this.holds.discard(id)
    }
}

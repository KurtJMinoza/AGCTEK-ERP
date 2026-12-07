import { Module, forwardRef } from '@nestjs/common'
import { MmModule } from '../mm/mm.module'
import { ScmModule } from '../scm/scm.module'
import { FicoModule } from '../fico/fico.module'
import { RetailModule } from '../retail/retail.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { CustomerController } from './customer.controller'
import { CustomerService } from './customer.service'
import { ProductController } from './product.controller'
import { ProductService } from './product.service'
import { SalesOrderController } from './sales-order.controller'
import { OrderTrackingService } from './order-tracking.service'
import { SalesOrderService } from './sales-order.service'
import { SdSalesOrderFinanceService } from './sd-sales-order-finance.service'
import { SdReturnRequestFinanceService } from './sd-return-request-finance.service'
import { SdExtPlatformFinanceService } from './sd-ext-platform-finance.service'
import { SdEventEmitterService } from './sd-event-emitter.service'
import { SdMmEventConsumer } from './sd-mm-event.consumer'
import { SdMmOrchestrationService } from './sd-mm-orchestration.service'
import { ProductMaterialAssignmentService } from './product-material-assignment.service'
import { ProductMaterialAssignmentController } from './product-material-assignment.controller'
import { MaterialResolutionService } from './material-resolution.service'
import { ProductOptionVariantsService } from './product-option-variants.service'
import { FulfillmentDeterminationService } from './fulfillment-determination.service'
import { CommercialAvailabilityService } from './commercial-availability.service'
import { SdFulfillmentService } from './sd-fulfillment.service'
import { SdMmPipelineService } from './sd-mm-pipeline.service'
import { SdMaterialReferenceService } from './sd-material-reference.service'
import { SdMaterialReferenceController } from './sd-material-reference.controller'
import { QuotationService } from './quotation.service'
import { QuotationMailService } from './mail.service'
import { QuotationController } from './quotation.controller'
import { QuotationPdfService } from './quotation-pdf.service'
import { QuotationEmailService } from './quotation-email.service'
import {
    QuotationEmailController,
    QuotationEmailTemplateController,
} from './quotation-email.controller'
import { SalesReturnService } from './sales-return.service'
import { SalesReturnController } from './sales-return.controller'
import { SalesInvoiceService } from './sales-invoice.service'
import { SdFulfillmentEventsListener } from './sd-fulfillment-events.listener'
import { OrderTrackingNotifierListener } from './order-tracking-notifier.listener'
import { ReturnRequestService } from './return-request.service'
import { ReturnRequestController } from './return-request.controller'
import { ReviewModule } from './reviews/review.module'
import { DeliveryController } from './delivery.controller'
import { DeliveryMonitorService } from './delivery-monitor.service'
import { SalesInvoiceController } from './sales-invoice.controller'
import { SalesInvoicePdfService } from './sales-invoice-pdf.service'
import { ProductFamilyService } from './product-family.service'
import { ProductVariantService } from './product-variant.service'
import { ProductMaterialLinkService } from './product-material-link.service'
import { PricingConditionController } from './pricing-condition.controller'
import { PricingConditionService } from './pricing-condition.service'
import { PricingResolutionService } from './pricing-resolution.service'
import { DiscountController } from './discount/discount.controller'
import { DiscountService } from './discount/discount.service'
import { DiscountResolutionService } from './discount/discount-resolution.service'
import { SalesAnalyticsController } from './sales-analytics.controller'
import { UploadsController } from './uploads.controller'
import { SalesAnalyticsService } from './sales-analytics.service'
import { SalesPerformanceService } from './sales-performance.service'
import { MonthlyCollectionService } from './monthly-collection.service'
import { BackorderReportController } from './backorder-report.controller'
import { BackorderReportService } from './backorder-report.service'
import { ProductImportController } from './product-import.controller'
import { ProductImportService } from './product-import.service'
import { ProductBarcodeController } from './product-barcode.controller'
import { ProductBarcodeService } from './product-barcode.service'
import { PosController } from './pos/pos.controller'
import { PosCheckoutService } from './pos/pos-checkout.service'
import { PosSessionService } from './pos/pos-session.service'
import { PosHoldService } from './pos/pos-hold.service'
import { PosCustomerService } from './pos/pos-customer.service'
import { PosVoidService } from './pos/pos-void.service'
import { PosPaymentCorrectionService } from './pos/pos-payment-correction.service'
import { PosPaymentMethodService } from './pos/pos-payment-method.service'
import { PosRefundService } from './pos/pos-refund.service'
import { PosCollectionService } from './pos/pos-collection.service'
import { PosDepositService } from './pos/pos-deposit.service'
import { PosAccountingService } from './pos/pos-accounting.service'
import { PosRevenuePostingListener } from './pos/pos-revenue-posting.listener'
import { ReturnRefundPostingListener } from './return-refund-posting.listener'
import { PosEmployeeService } from './pos/pos-employee.service'
import { ExtPlatformTransactionController } from './ext-platform-transaction.controller'
import { ExtPlatformTransactionService } from './ext-platform-transaction.service'
import { SdExtPlatformSettlementService } from './sd-ext-platform-settlement.service'
import { SdSaleTaxResolutionService } from './sd-sale-tax-resolution.service'
import { ExternalPlatformPricingService } from './external-platform-pricing.service'
import { ExternalPlatformConfigurationService } from './external-platform-configuration.service'

@Module({
    imports: [
        forwardRef(() => MmModule),
        forwardRef(() => ScmModule),
        FicoModule,
        RetailModule,
        NotificationsModule,
        ReviewModule,
    ],
    controllers: [
        SalesOrderController,
        CustomerController,
        ProductController,
        ProductMaterialAssignmentController,
        SdMaterialReferenceController,
        QuotationController,
        QuotationEmailController,
        QuotationEmailTemplateController,
        SalesReturnController,
        ReturnRequestController,
        DeliveryController,
        SalesInvoiceController,
        PricingConditionController,
        DiscountController,
        SalesAnalyticsController,
        UploadsController,
        BackorderReportController,
        ProductImportController,
        ProductBarcodeController,
        PosController,
        ExtPlatformTransactionController,
    ],
    providers: [
        CustomerService,
        ProductService,
        SalesOrderService,
        SdSalesOrderFinanceService,
        SdReturnRequestFinanceService,
        SdExtPlatformFinanceService,
        SdEventEmitterService,
        SdMmEventConsumer,
        SdMmOrchestrationService,
        ProductMaterialAssignmentService,
        MaterialResolutionService,
        ProductOptionVariantsService,
        FulfillmentDeterminationService,
        CommercialAvailabilityService,
        SdFulfillmentService,
        SdMmPipelineService,
        SdMaterialReferenceService,
        QuotationService,
        QuotationPdfService,
        QuotationMailService,
        QuotationEmailService,
        SalesReturnService,
        SalesInvoiceService,
        SdFulfillmentEventsListener,
        ReturnRequestService,
        DeliveryMonitorService,
        SalesInvoicePdfService,
        OrderTrackingService,
        OrderTrackingNotifierListener,
        ProductFamilyService,
        ProductVariantService,
        ProductMaterialLinkService,
        PricingConditionService,
        PricingResolutionService,
        DiscountService,
        DiscountResolutionService,
        SalesAnalyticsService,
        SalesPerformanceService,
        MonthlyCollectionService,
        BackorderReportService,
        ProductImportService,
        ProductBarcodeService,
        PosCheckoutService,
        PosSessionService,
        PosHoldService,
        PosCustomerService,
        PosVoidService,
        PosPaymentCorrectionService,
        PosPaymentMethodService,
        PosRefundService,
        PosEmployeeService,
        PosCollectionService,
        PosDepositService,
        PosAccountingService,
        PosRevenuePostingListener,
        ReturnRefundPostingListener,
        ExtPlatformTransactionService,
        SdExtPlatformSettlementService,
        SdSaleTaxResolutionService,
        ExternalPlatformPricingService,
        ExternalPlatformConfigurationService,
    ],
    exports: [
        SalesOrderService,
        SalesInvoiceService,
        SdEventEmitterService,
        SdMmPipelineService,
        CustomerService,
        QuotationService,
        QuotationEmailService,
        QuotationMailService,
        SalesReturnService,
        ReturnRequestService,
        ReviewModule,
        DiscountResolutionService,
        DiscountService,
    ],
})
export class SdModule {}

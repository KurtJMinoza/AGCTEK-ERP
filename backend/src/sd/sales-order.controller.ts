import {
    UnauthorizedException,
    BadRequestException,
    Body,
    Controller,
    Get,
    Headers,
    Param,
    Patch,
    Post,
    Query,
    Req,
} from '@nestjs/common'
import {
    ChangeSalesOrderLineQtyDto,
    CreateMarketplaceCheckoutDto,
    CreateRetailSalesOrderDto,
    CreateSalesOrderDto,
    CustomerCancelOrderDto,
    IssueSalesOrderDto,
    ListSalesOrdersQueryDto,
    UpdateOrderPaymentStatusDto,
    UpdateRetailSalesOrderStatusDto,
} from './dto/sales-order.dto'
import { SalesOrderService } from './sales-order.service'
import { SdMmOrchestrationService } from './sd-mm-orchestration.service'
import { RequirePermission } from '../permissions/permission.guard'
import { RetailSessionService } from '../retail/retail-session.service'
import { ReturnRequestService } from './return-request.service'
import { OrderTrackingService } from './order-tracking.service'
import {
    CreateCustomerReturnRequestDto,
} from './dto/sales-order.dto'
import type { FastifyRequest } from 'fastify'
import { CurrentUser, type AuthRequestUser } from '../auth/auth.decorator'
import {
    DELIVERY_IMAGE_MAX_BYTES,
    saveDeliveryProofImage,
} from './product-image-storage'

@Controller('sd/sales-orders')
export class SalesOrderController {
    constructor(
        private salesOrders: SalesOrderService,
        private orchestration: SdMmOrchestrationService,
        private retailSessions: RetailSessionService,
        private returnRequests: ReturnRequestService,
        private orderTracking: OrderTrackingService,
    ) {}

    @Get()
    list(@Query() query: ListSalesOrdersQueryDto) {
        return this.salesOrders.list(query)
    }

    @Post()
    @RequirePermission('sd.sales-orders', 'create')
    create(@Body() dto: CreateSalesOrderDto) {
        return this.salesOrders.create(dto)
    }

    @Post('retail')
    @RequirePermission(['sd.pos', 'sd.sales-orders'], 'create')
    createRetail(
        @Body() dto: CreateRetailSalesOrderDto,
        @Headers('authorization') authorization?: string,
        @CurrentUser() user?: AuthRequestUser,
    ) {
        return this.salesOrders.createRetail(
            dto,
            this.retailSessions.clientIdFromAuthorization(authorization),
            user ?? null,
        )
    }

    /** Mixed-division storefront cart → one ECOMMERCE sales order per division. */
    @Post('retail/checkout')
    createMarketplaceCheckout(
        @Body() dto: CreateMarketplaceCheckoutDto,
        @Headers('authorization') authorization?: string,
        @CurrentUser() user?: AuthRequestUser,
    ) {
        return this.salesOrders.createMarketplaceCheckout(
            dto,
            this.retailSessions.clientIdFromAuthorization(authorization),
            user ?? null,
        )
    }

    @Patch('retail/:id/status')
    @RequirePermission(['sd.sales-orders', 'sd.pos'], 'update')
    updateRetailStatus(
        @Param('id') id: string,
        @Body() dto: UpdateRetailSalesOrderStatusDto,
    ) {
        return this.salesOrders.updateRetailStatus(id, dto)
    }

    /**
     * Customer self-service cancellation before warehouse processing. The
     * customer must be signed in and own the order; the MM reservation is
     * released and open picking tasks are cancelled.
     */
    @Post('retail/:id/cancel')
    customerCancel(
        @Param('id') id: string,
        @Body() dto: CustomerCancelOrderDto,
        @Headers('authorization') authorization?: string,
    ) {
        return this.salesOrders.cancelRetailOrderForCustomer(
            id,
            this.retailSessions.clientIdFromAuthorization(authorization),
            dto,
        )
    }

    /**
     * Storefront tracking badges for My Orders (`?ids=a,b,c`, max 100). Only
     * the signed-in shopper's own orders are returned.
     */
    @Get('retail/tracking')
    customerTrackingBatch(
        @Query('ids') ids: string | undefined,
        @Headers('authorization') authorization?: string,
    ) {
        return this.orderTracking.buildManyForCustomer(
            (ids ?? '').split(',').map((s) => s.trim()).filter(Boolean),
            this.retailSessions.clientIdFromAuthorization(authorization),
        )
    }

    /** Owner mints a shareable read-only tracking link (no sign-in needed to open it). */
    @Post('retail/:id/tracking-link')
    customerTrackingLink(
        @Param('id') id: string,
        @Headers('authorization') authorization?: string,
    ) {
        return this.orderTracking.issueTrackingLink(
            id,
            this.retailSessions.clientIdFromAuthorization(authorization),
        )
    }

    /** Public tracking via signed link: timeline + delayed map, coarse drop-off area. */
    @Get('public/tracking/:token')
    publicTracking(@Param('token') token: string) {
        return this.orderTracking.buildForTrackingLink(token)
    }

    /** Storefront order timeline; In transit only after driver Start Route. */
    @Get('retail/:id/tracking')
    customerTracking(
        @Param('id') id: string,
        @Headers('authorization') authorization?: string,
    ) {
        return this.orderTracking.buildForCustomer(
            id,
            this.retailSessions.clientIdFromAuthorization(authorization),
        )
    }

    /**
     * Storefront return request for a delivered order. The shopper must be
     * signed in and own the order; company scope is resolved server-side.
     */
    @Post('retail/:id/returns')
    requestReturn(
        @Param('id') id: string,
        @Body() dto: CreateCustomerReturnRequestDto,
        @Headers('authorization') authorization?: string,
    ) {
        const clientId = this.retailSessions.clientIdFromAuthorization(
            authorization,
        )
        if (!clientId) {
            throw new UnauthorizedException(
                'Please sign in to request a return',
            )
        }
        return this.returnRequests.createForCustomer(clientId, id, dto)
    }

    /** The signed-in shopper's own return requests (My Returns view). */
    @Get('retail/returns')
    listMyReturns(@Headers('authorization') authorization?: string) {
        const clientId = this.retailSessions.clientIdFromAuthorization(
            authorization,
        )
        if (!clientId) {
            throw new UnauthorizedException(
                'Please sign in to view your returns',
            )
        }
        return this.returnRequests.listForCustomer(clientId)
    }

    /** Multipart POD upload (field `file`); returns `{ imageUrl }` to attach to an order. */
    @Post('delivery-proof-image')
    @RequirePermission(['sd.sales-orders', 'sd.pos'], 'update')
    async uploadDeliveryProof(@Req() req: FastifyRequest) {
        let buffer: Buffer | null = null
        for await (const part of req.parts({
            limits: { fileSize: DELIVERY_IMAGE_MAX_BYTES, files: 1 },
        })) {
            if (part.type === 'file' && !buffer) buffer = await part.toBuffer()
        }
        if (!buffer || buffer.length === 0) {
            throw new BadRequestException(
                'Proof-of-delivery image is required',
            )
        }
        return { imageUrl: saveDeliveryProofImage(buffer) }
    }

    /** Read-only FICO journals + accounting events linked to this sales order. */
    @Get(':id/accounting')
    @RequirePermission(['sd.sales-orders', 'sd.pos', 'fico.journal-entries'], 'read')
    findAccounting(
        @Param('id') id: string,
        @Query('companyId') companyId?: string,
    ) {
        return this.salesOrders.findAccounting(id, companyId)
    }

    @Get(':id')
    @RequirePermission(['sd.sales-orders', 'sd.pos'], 'read')
    findOne(
        @Param('id') id: string,
        @Query('companyId') companyId?: string,
    ) {
        return this.salesOrders.findOne(id, companyId)
    }

    @Post(':id/confirm')
    @RequirePermission('sd.sales-orders', 'update')
    confirm(@Param('id') id: string) {
        return this.salesOrders.confirm(id)
    }

    /** Idempotently create the missing MM reservation/allocation/picking work. */
    @Post(':id/fulfillment')
    @RequirePermission(['sd.sales-orders', 'sd.deliveries'], 'update')
    createMissingFulfillment(@Param('id') id: string) {
        return this.salesOrders.createMissingFulfillment(id)
    }

    /** Admin: mark a demo payment Paid / Failed / Cancelled / Refunded. */
    @Patch(':id/payment')
    @RequirePermission('sd.sales-orders', 'update')
    updateOrderPayment(
        @Param('id') id: string,
        @Body() dto: UpdateOrderPaymentStatusDto,
    ) {
        return this.salesOrders.updateOrderPaymentStatus(id, dto)
    }

    @Post(':id/cancel')
    @RequirePermission('sd.sales-orders', 'update')
    cancel(@Param('id') id: string) {
        return this.salesOrders.cancel(id)
    }

    @Patch(':id/lines/:lineId/quantity')
    @RequirePermission('sd.sales-orders', 'update')
    changeQuantity(
        @Param('id') id: string,
        @Param('lineId') lineId: string,
        @Body() dto: ChangeSalesOrderLineQtyDto,
    ) {
        return this.salesOrders.changeQuantity(id, lineId, dto)
    }

    @Post(':id/issue')
    @RequirePermission(['sd.sales-orders', 'sd.deliveries'], 'update')
    issue(@Param('id') id: string, @Body() dto: IssueSalesOrderDto) {
        return this.orchestration.issueSalesOrder({
            salesOrderId: id,
            storageBinId: dto.storageBinId ?? 'bin-default',
            createdBy: dto.createdBy,
        })
    }
}

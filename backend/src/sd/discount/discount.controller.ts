import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Patch,
    Post,
    Put,
    Query,
} from '@nestjs/common'
import { CurrentUser, type AuthRequestUser } from '../../auth/auth.decorator'
import { RequirePermission } from '../../permissions/permission.guard'
import { DiscountService } from './discount.service'
import {
    AssignCategoriesDto,
    AssignProductsDto,
    CreateDiscountTemplateDto,
    DiscountListQueryDto,
    ExcludeProductsFromCategoryDto,
    PreviewDiscountDto,
    ResolveDiscountDto,
    SetDiscountStatusDto,
    UpdateDiscountTemplateDto,
} from './dto/discount.dto'

@Controller('sd/discounts')
export class DiscountController {
    constructor(private readonly discounts: DiscountService) {}

    @Get('templates')
    @RequirePermission(['sd.discounts', 'sd.pricing-conditions'], 'read')
    list(@Query() query: DiscountListQueryDto) {
        return this.discounts.listTemplates(query)
    }

    @Get('templates/:id')
    @RequirePermission(['sd.discounts', 'sd.pricing-conditions'], 'read')
    get(@Param('id') id: string) {
        return this.discounts.getTemplate(id)
    }

    @Post('templates')
    @RequirePermission(['sd.discounts-manage', 'sd.pricing-conditions'], 'create')
    create(
        @Body() dto: CreateDiscountTemplateDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.createTemplate(dto, user)
    }

    @Put('templates/:id')
    @RequirePermission(['sd.discounts-manage', 'sd.pricing-conditions'], 'update')
    update(
        @Param('id') id: string,
        @Body() dto: UpdateDiscountTemplateDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.updateTemplate(id, dto, user)
    }

    @Patch('templates/:id/status')
    @RequirePermission(
        ['sd.discounts-activate', 'sd.discounts-manage', 'sd.pricing-conditions'],
        'update',
    )
    setStatus(
        @Param('id') id: string,
        @Body() dto: SetDiscountStatusDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.setStatus(id, dto, user)
    }

    @Post('templates/:id/products')
    @RequirePermission(['sd.discounts-assign', 'sd.pricing-conditions'], 'update')
    assignProducts(
        @Param('id') id: string,
        @Body() dto: AssignProductsDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.assignProducts(id, dto, user)
    }

    @Delete('templates/:id/products/:productId')
    @RequirePermission(['sd.discounts-assign', 'sd.pricing-conditions'], 'update')
    unassignProduct(
        @Param('id') id: string,
        @Param('productId') productId: string,
        @Query('companyId') companyId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.unassignProduct(id, productId, companyId, user)
    }

    @Post('templates/:id/categories')
    @RequirePermission(['sd.discounts-assign', 'sd.pricing-conditions'], 'update')
    assignCategories(
        @Param('id') id: string,
        @Body() dto: AssignCategoriesDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.assignCategories(id, dto, user)
    }

    @Delete('templates/:id/categories/:categoryCode')
    @RequirePermission(['sd.discounts-assign', 'sd.pricing-conditions'], 'update')
    unassignCategory(
        @Param('id') id: string,
        @Param('categoryCode') categoryCode: string,
        @Query('companyId') companyId: string,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.unassignCategory(
            id,
            categoryCode,
            companyId,
            user,
        )
    }

    @Post('category-assignments/:assignmentId/exclusions')
    @RequirePermission(['sd.discounts-assign', 'sd.pricing-conditions'], 'update')
    exclude(
        @Param('assignmentId') assignmentId: string,
        @Body() dto: ExcludeProductsFromCategoryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.discounts.excludeProductsFromCategory(
            assignmentId,
            dto,
            user,
        )
    }

    @Post('resolve')
    @RequirePermission(
        ['sd.discounts', 'sd.pos', 'sd.sales-orders', 'sd.pricing-conditions'],
        'read',
    )
    resolve(@Body() dto: ResolveDiscountDto) {
        return this.discounts.resolve(dto)
    }

    @Post('preview')
    @RequirePermission(['sd.discounts', 'sd.pricing-conditions'], 'read')
    preview(@Body() dto: PreviewDiscountDto) {
        return this.discounts.preview(dto)
    }

    @Get('history')
    @RequirePermission(
        ['sd.discounts-history', 'sd.discounts', 'sd.pricing-conditions'],
        'read',
    )
    history(
        @Query('companyId') companyId: string,
        @Query('page') page?: string,
        @Query('pageSize') pageSize?: string,
    ) {
        return this.discounts.listHistory(
            companyId,
            page ? Number(page) : 1,
            pageSize ? Number(pageSize) : 50,
        )
    }
}

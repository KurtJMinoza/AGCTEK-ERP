import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common'
import { CurrentUser, type AuthRequestUser } from '../../auth/auth.decorator'
import { FicoCompanyAccessService } from '../../fico/fico-company-access.service'
import { RequirePermission } from '../../permissions/permission.guard'
import {
    CreateResellerTierDto,
    ListTiersQueryDto,
    UpdateResellerTierDto,
    UpsertResellerSettingsDto,
} from './dto/reseller.dto'
import { CrmResellerProgramService } from './reseller-program.service'

@Controller('crm/reseller-settings')
export class CrmResellerSettingsController {
    constructor(
        private readonly program: CrmResellerProgramService,
        private readonly access: FicoCompanyAccessService,
    ) {}

    @Get('companies')
    @RequirePermission('crm.reseller-settings', 'read')
    companies(@CurrentUser() user: AuthRequestUser) {
        return this.access.listAccessibleCompanies(user)
    }

    @Get('history')
    @RequirePermission('crm.reseller-settings', 'read')
    history(@Query('companyId') companyId: string, @CurrentUser() user: AuthRequestUser) {
        return this.program.settingsHistory(companyId, user)
    }

    @Get()
    @RequirePermission('crm.reseller-settings', 'read')
    get(@Query('companyId') companyId: string, @CurrentUser() user: AuthRequestUser) {
        return this.program.getSettings(companyId, user)
    }

    @Put()
    @RequirePermission('crm.reseller-settings', 'update')
    put(@Body() dto: UpsertResellerSettingsDto, @CurrentUser() user: AuthRequestUser) {
        return this.program.updateSettings(dto, user)
    }
}

@Controller('crm/reseller-tiers')
export class CrmResellerTiersController {
    constructor(private readonly program: CrmResellerProgramService) {}

    @Get()
    @RequirePermission('crm.reseller-settings', 'read')
    list(@Query() query: ListTiersQueryDto, @CurrentUser() user: AuthRequestUser) {
        return this.program.listTiers(query.companyId, user)
    }

    @Get(':id/history')
    @RequirePermission('crm.reseller-settings', 'read')
    history(@Param('id') id: string, @CurrentUser() user: AuthRequestUser) {
        return this.program.tierHistory(id, user)
    }

    @Post()
    @RequirePermission('crm.reseller-settings', 'update')
    create(@Body() dto: CreateResellerTierDto, @CurrentUser() user: AuthRequestUser) {
        return this.program.createTier(dto, user)
    }

    @Patch(':id')
    @RequirePermission('crm.reseller-settings', 'update')
    update(
        @Param('id') id: string,
        @Body() dto: UpdateResellerTierDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.program.updateTier(id, dto, user)
    }
}

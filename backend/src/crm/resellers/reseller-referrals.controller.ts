import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common'
import { CurrentUser, type AuthRequestUser } from '../../auth/auth.decorator'
import { RequirePermission } from '../../permissions/permission.guard'
import { GetCustomerReferralQueryDto, PutCustomerReferralDto } from './dto/reseller.dto'
import { CrmResellerReferralsService } from './reseller-referrals.service'

@Controller('crm/customers')
export class CrmResellerReferralsController {
    constructor(private readonly referrals: CrmResellerReferralsService) {}

    @Get(':customerId/referral')
    @RequirePermission('crm.customers', 'read')
    get(
        @Param('customerId') customerId: string,
        @Query() query: GetCustomerReferralQueryDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.referrals.get(customerId, query.companyId, user)
    }

    @Put(':customerId/referral')
    @RequirePermission('crm.resellers', 'update')
    put(
        @Param('customerId') customerId: string,
        @Body() dto: PutCustomerReferralDto,
        @CurrentUser() user: AuthRequestUser,
    ) {
        return this.referrals.put(customerId, dto, user)
    }
}

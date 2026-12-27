import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { CrmResellerMembershipService } from './reseller-membership.service'

const INTERVAL_MS = 60 * 60_000

/** Renews or expires ended membership terms. Same interval style as the rebate poller. */
@Injectable()
export class CrmResellerMembershipPoller implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(CrmResellerMembershipPoller.name)
    private timer: ReturnType<typeof setInterval> | null = null

    constructor(private readonly membership: CrmResellerMembershipService) {}

    onModuleInit() {
        void this.tick()
        this.timer = setInterval(() => {
            void this.tick()
        }, INTERVAL_MS)
        if (typeof this.timer.unref === 'function') this.timer.unref()
    }

    private async tick() {
        try {
            await this.membership.evaluateDue()
        } catch (error) {
            this.logger.error(
                `Reseller membership check failed: ${error instanceof Error ? error.message : String(error)}`,
            )
        }
    }

    onModuleDestroy() {
        if (this.timer) clearInterval(this.timer)
        this.timer = null
    }
}

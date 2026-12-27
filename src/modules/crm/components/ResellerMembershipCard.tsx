'use client'

import Card from '@/components/ui/Card'
import Progress from '@/components/ui/Progress'
import type { ResellerMembership } from '../types'
import { formatDate, formatMoney } from '../utils/format'

const MODE_TEXT: Record<ResellerMembership['mode'], string> = {
    VOLUME_RENEWAL: 'Renews each term when purchases reach the minimum.',
    FIXED_TERM: 'Ends when the term ends. Reactivate to start a new term.',
    LIFETIME: 'Never expires.',
}

/** Server-computed membership term; the page only displays it. */
export default function ResellerMembershipCard({
    membership,
}: {
    membership: ResellerMembership
}) {
    const minimum = Number(membership.minimumPurchase)
    const purchased = Number(membership.purchased)
    const percent =
        minimum > 0
            ? Math.min(100, Math.round((purchased / minimum) * 100))
            : 100
    return (
        <Card bodyClass="p-4">
            <h6 className="mb-3">Membership</h6>
            <p className="mb-3 text-sm text-gray-500">
                {MODE_TEXT[membership.mode]}
            </p>
            <dl className="grid gap-2 text-sm">
                <Row
                    label="Term started"
                    value={formatDate(membership.termStartedAt)}
                />
                <Row
                    label="Term ends"
                    value={
                        membership.termEndsAt
                            ? formatDate(membership.termEndsAt)
                            : 'Never'
                    }
                />
                {membership.mode === 'VOLUME_RENEWAL' ? (
                    <>
                        <Row
                            label="Bought this term"
                            value={formatMoney(purchased)}
                        />
                        <Row
                            label="Minimum to renew"
                            value={formatMoney(minimum)}
                        />
                        {minimum > 0 ? (
                            <Row
                                label="Still needed"
                                value={formatMoney(
                                    Number(membership.remaining),
                                )}
                            />
                        ) : null}
                    </>
                ) : null}
                {membership.graceEndsAt && membership.mode !== 'LIFETIME' ? (
                    <Row
                        label="Grace period ends"
                        value={formatDate(membership.graceEndsAt)}
                    />
                ) : null}
            </dl>
            {membership.mode === 'VOLUME_RENEWAL' && minimum > 0 ? (
                <Progress className="mt-3" percent={percent} size="sm" />
            ) : null}
        </Card>
    )
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex justify-between gap-2">
            <dt className="text-gray-500">{label}</dt>
            <dd>{value}</dd>
        </div>
    )
}

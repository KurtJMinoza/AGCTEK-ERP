import { BadRequestException } from '@nestjs/common'

/** Parse YYYY-MM-DD (or ISO) into a UTC noon Date for stable calendar-day storage. */
export function parsePosBusinessDate(raw: string | null | undefined): Date | null {
    if (raw == null) return null
    const text = String(raw).trim()
    if (!text) return null
    const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
    if (dayOnly) {
        const y = Number(dayOnly[1])
        const m = Number(dayOnly[2])
        const d = Number(dayOnly[3])
        const date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0, 0))
        if (
            date.getUTCFullYear() !== y ||
            date.getUTCMonth() !== m - 1 ||
            date.getUTCDate() !== d
        ) {
            throw new BadRequestException('Invalid business date.')
        }
        return date
    }
    const parsed = new Date(text)
    if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException('Invalid business date.')
    }
    return new Date(
        Date.UTC(
            parsed.getUTCFullYear(),
            parsed.getUTCMonth(),
            parsed.getUTCDate(),
            12,
            0,
            0,
            0,
        ),
    )
}

/** Calendar day used for POS sale / GI / accounting when a session override is set. */
export function resolvePosTransactionDate(sessionBusinessDate: Date | null | undefined): Date {
    if (sessionBusinessDate) {
        return new Date(
            Date.UTC(
                sessionBusinessDate.getUTCFullYear(),
                sessionBusinessDate.getUTCMonth(),
                sessionBusinessDate.getUTCDate(),
                12,
                0,
                0,
                0,
            ),
        )
    }
    const now = new Date()
    return new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0, 0),
    )
}

export function assertPosBusinessDateNotFuture(date: Date) {
    const today = resolvePosTransactionDate(null)
    if (date.getTime() > today.getTime() + 12 * 60 * 60 * 1000) {
        throw new BadRequestException(
            'POS business date cannot be in the future.',
        )
    }
}

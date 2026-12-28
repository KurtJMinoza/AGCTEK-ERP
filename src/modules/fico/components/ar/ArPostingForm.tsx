'use client'

import type { ReactNode } from 'react'
import dayjs from 'dayjs'
import { HiOutlinePaperClip, HiOutlineX } from 'react-icons/hi'
import FormDialog from '@/components/shared/FormDialog'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Upload from '@/components/ui/Upload'
import { FormItem } from '@/components/ui/Form'
import { journalPortalSelectProps } from '../journal/journalUi'

// Keep menus above the scrolling form, but match the field width on small screens.
export const postingSelectProps = {
    ...journalPortalSelectProps,
    styles: { menuPortal: journalPortalSelectProps.styles.menuPortal },
    size: 'sm' as const,
}

export const readFileAsBase64 = (file: File) =>
    new Promise<{ contentBase64: string; mimeType: string }>(
        (resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => {
                const result = String(reader.result ?? '')
                const comma = result.indexOf(',')
                resolve({
                    contentBase64:
                        comma >= 0 ? result.slice(comma + 1) : result,
                    mimeType: file.type || 'application/octet-stream',
                })
            }
            reader.onerror = () =>
                reject(new Error('Unable to read attachment'))
            reader.readAsDataURL(file)
        },
    )

export function PostingDateField({
    id,
    label,
    value,
    onChange,
}: {
    id: string
    label: string
    value: Date | null
    onChange: (date: Date | null) => void
}) {
    return (
        <FormItem label={label} htmlFor={id} asterisk>
            <Input
                id={id}
                size="sm"
                type="date"
                required
                className="min-w-0 dark:[color-scheme:dark]"
                value={value ? dayjs(value).format('YYYY-MM-DD') : ''}
                onChange={(e) =>
                    onChange(
                        e.target.value ? dayjs(e.target.value).toDate() : null,
                    )
                }
            />
        </FormItem>
    )
}

export function PostingAttachment({
    file,
    onChange,
}: {
    file: File | null
    onChange: (file: File | null) => void
}) {
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Upload
                showList={false}
                uploadLimit={1}
                fileList={file ? [file] : []}
                onChange={(files) => onChange(files[0] ?? null)}
            >
                <Button type="button" size="sm" icon={<HiOutlinePaperClip />}>
                    {file ? 'Replace file' : 'Attach file'}
                </Button>
            </Upload>
            {file ? (
                <div className="flex min-w-0 flex-1 items-center gap-1 text-sm">
                    <span className="truncate" title={file.name}>
                        {file.name}
                    </span>
                    <Button
                        size="xs"
                        variant="plain"
                        aria-label="Remove attachment"
                        icon={<HiOutlineX />}
                        onClick={() => onChange(null)}
                    />
                </div>
            ) : (
                <span className="text-xs text-gray-500 dark:text-gray-400">
                    Optional supporting document
                </span>
            )}
        </div>
    )
}

type Props = {
    open: boolean
    title: string
    icon: ReactNode
    description: string
    width: number
    children: ReactNode
    summary: ReactNode
    error: string
    loading: boolean
    disabled?: boolean
    confirmText: string
    onClose: () => void
    onSubmit: () => Promise<void>
}

export default function ArPostingForm({
    open,
    title,
    icon,
    description,
    width,
    children,
    summary,
    error,
    loading,
    disabled,
    confirmText,
    onClose,
    onSubmit,
}: Props) {
    return (
        <FormDialog
            isOpen={open}
            onClose={() => {
                if (!loading) onClose()
            }}
            closable={!loading}
            width={width}
            contentLabel={title}
            title={title}
            icon={icon}
            description={description}
            headerClassName="[&_h4]:whitespace-normal [&_h4]:leading-snug max-sm:[&_p]:hidden"
            iconClassName="bg-primary-subtle text-primary max-sm:!hidden"
            bodyClassName="space-y-5 [&_.form-item]:mb-0 [&_.form-item]:min-w-0 [&_.form-label]:mb-1.5 [&_.form-label]:text-[13px]"
            footerClassName="!gap-y-3"
            footer={
                <>
                    {error && (
                        <p
                            role="alert"
                            className="max-h-[16dvh] w-full overflow-y-auto break-words text-sm font-medium text-red-600 dark:text-red-300"
                        >
                            {error}
                        </p>
                    )}
                    <div className="mr-auto min-w-0 max-w-full max-sm:w-full [@media(max-height:480px)]:hidden">
                        {summary}
                    </div>
                    <Button
                        size="sm"
                        variant="plain"
                        disabled={loading}
                        aria-disabled={loading}
                        onClick={onClose}
                    >
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        variant="solid"
                        className="max-sm:!px-3"
                        loading={loading}
                        disabled={loading || disabled}
                        aria-disabled={loading || disabled}
                        onClick={() => void onSubmit()}
                    >
                        {confirmText}
                    </Button>
                </>
            }
        >
            {children}
        </FormDialog>
    )
}

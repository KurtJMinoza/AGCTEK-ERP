'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import Alert from '@/components/ui/Alert'
import Button from '@/components/ui/Button'
import Checkbox from '@/components/ui/Checkbox'
import Input from '@/components/ui/Input'
import { Form, FormItem } from '@/components/ui/Form'
import FormDialog from '@/components/shared/FormDialog'
import { getApiErrorMessage } from '@/modules/scm/utils/apiError'
import { apiLookupReseller } from '../services/crmApi'
import { enumOptions, formatMoney } from '../utils/format'
import {
    RESELLER_PAYMENT_METHODS,
    RESELLER_REFERRAL_SOURCES,
    type ResellerRegistration,
    type ResellerRegistrationInput,
    type ResellerTier,
} from '../types'
import CrmSelect from './CrmSelect'
import CustomerSelect from './CustomerSelect'
import { useCrmCustomers } from '../hooks/useCrmCustomers'

const MONEY = /^\d{1,16}(\.\d{1,2})?$/

const schema = z
    .object({
        fullName: z.string().trim().min(1, 'Full name is required').max(200),
        nickname: z.string().trim().min(1, 'Nickname is required').max(80),
        businessName: z.string().trim().min(1, 'Business name is required').max(200),
        mobile: z.string().trim().min(1, 'Mobile is required').max(40),
        email: z.string().trim().min(1, 'Email is required').email('Enter a valid email').max(200),
        fbAccount: z.string().trim().min(1, 'Facebook account is required').max(120),
        messagingHandle: z.string().trim().min(1, 'Messaging handle is required').max(120),
        cityProvince: z.string().trim().min(1, 'City / province is required').max(120),
        address: z.string().trim().min(1, 'Address is required').max(300),
        tierId: z.string().min(1, 'Select a package'),
        referralSource: z.enum(RESELLER_REFERRAL_SOURCES),
        recruiterCode: z.string().trim().max(20),
        referralSourceOther: z.string().trim().max(200),
        paymentMethod: z.enum(RESELLER_PAYMENT_METHODS),
        paymentReference: z.string().trim().max(80),
        preferredCourier: z.string().trim().min(1, 'Courier is required').max(80),
        deliveryAddress: z.string().trim().min(1, 'Delivery address is required').max(300),
        shippingFee: z.string().trim().regex(MONEY, 'Enter a shipping fee such as 0.00'),
        confirmedDetails: z.boolean(),
        acceptedTerms: z.boolean(),
        customerId: z.string().nullable(),
    })
    .superRefine((values, ctx) => {
        if (values.referralSource === 'REFERRED_BY_RESELLER' && !values.recruiterCode) {
            ctx.addIssue({ code: 'custom', path: ['recruiterCode'], message: 'Enter the recruiter Reseller ID' })
        }
        if (values.referralSource === 'OTHER' && !values.referralSourceOther) {
            ctx.addIssue({ code: 'custom', path: ['referralSourceOther'], message: 'Describe the source' })
        }
        if (values.paymentMethod !== 'CASH' && !values.paymentReference) {
            ctx.addIssue({ code: 'custom', path: ['paymentReference'], message: 'A reference is required' })
        }
        if (!values.confirmedDetails) {
            ctx.addIssue({ code: 'custom', path: ['confirmedDetails'], message: 'Confirm the details' })
        }
        if (!values.acceptedTerms) {
            ctx.addIssue({ code: 'custom', path: ['acceptedTerms'], message: 'Accept the terms' })
        }
    })

type FormShape = z.infer<typeof schema>

const emptyForm = (tierId = ''): FormShape => ({
    fullName: '',
    nickname: '',
    businessName: '',
    mobile: '',
    email: '',
    fbAccount: '',
    messagingHandle: '',
    cityProvince: '',
    address: '',
    tierId,
    referralSource: 'SOCIAL_MEDIA',
    recruiterCode: '',
    referralSourceOther: '',
    paymentMethod: 'CASH',
    paymentReference: '',
    preferredCourier: '',
    deliveryAddress: '',
    shippingFee: '0.00',
    confirmedDetails: false,
    acceptedTerms: false,
    customerId: null,
})

const toForm = (row: ResellerRegistration | null, tierId: string): FormShape =>
    row
        ? {
              fullName: row.fullName,
              nickname: row.nickname,
              businessName: row.businessName,
              mobile: row.mobile,
              email: row.email ?? '',
              fbAccount: row.fbAccount,
              messagingHandle: row.messagingHandle,
              cityProvince: row.cityProvince,
              address: row.address,
              tierId: row.tierId,
              referralSource: row.referralSource,
              recruiterCode: row.recruiterProfile?.resellerCode ?? '',
              referralSourceOther: row.referralSourceOther ?? '',
              paymentMethod: row.paymentMethod,
              paymentReference: row.paymentReference ?? '',
              preferredCourier: row.preferredCourier,
              deliveryAddress: row.deliveryAddress,
              shippingFee: row.shippingFee,
              confirmedDetails: row.confirmedDetails,
              acceptedTerms: row.acceptedTerms,
              customerId: row.customerId,
          }
        : emptyForm(tierId)

type ResellerRegistrationDialogProps = {
    isOpen: boolean
    companyId: string
    tiers: ResellerTier[]
    registration: ResellerRegistration | null
    onClose: () => void
    onSubmit: (body: ResellerRegistrationInput) => Promise<ResellerRegistration>
}

export default function ResellerRegistrationDialog({
    isOpen,
    companyId,
    tiers,
    registration,
    onClose,
    onSubmit,
}: ResellerRegistrationDialogProps) {
    const { customers } = useCrmCustomers()
    const [saving, setSaving] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const [recruiterName, setRecruiterName] = useState<string | null>(
        registration?.recruiterProfile
            ? registration.recruiterProfile.customer.contactName ||
                  registration.recruiterProfile.customer.companyName
            : null,
    )
    const form = useForm<FormShape>({
        resolver: zodResolver(schema),
        defaultValues: toForm(registration, tiers[0]?.id ?? ''),
    })
    const tierId = useWatch({ control: form.control, name: 'tierId' })
    const referralSource = useWatch({ control: form.control, name: 'referralSource' })
    const paymentMethod = useWatch({ control: form.control, name: 'paymentMethod' })
    const selected = tiers.find((tier) => tier.id === tierId) ?? null

    useEffect(() => {
        if (!isOpen) return
        form.reset(toForm(registration, tiers.find((tier) => tier.isActive)?.id ?? tiers[0]?.id ?? ''))
        setFormError(null)
        setRecruiterName(
            registration?.recruiterProfile
                ? registration.recruiterProfile.customer.contactName ||
                      registration.recruiterProfile.customer.companyName
                : null,
        )
    }, [isOpen, registration, tiers, form])

    const applyCustomer = (id: string | null) => {
        if (!id) return
        const customer = customers.find((row) => row.id === id)
        if (!customer) return
        const current = form.getValues()
        if (!current.businessName && customer.companyName) form.setValue('businessName', customer.companyName)
        if (!current.fullName && customer.contactName) form.setValue('fullName', customer.contactName)
        if (!current.email && customer.email) form.setValue('email', customer.email)
        if (!current.mobile && customer.phone) form.setValue('mobile', customer.phone)
    }

    const lookupRecruiter = async (code: string) => {
        const normalized = code.trim().toUpperCase()
        if (!normalized) {
            setRecruiterName(null)
            return
        }
        try {
            const match = await apiLookupReseller(companyId, normalized)
            setRecruiterName(match.name)
            form.clearErrors('recruiterCode')
        } catch (error) {
            setRecruiterName(null)
            form.setError('recruiterCode', {
                message: getApiErrorMessage(error, 'Active reseller not found'),
            })
        }
    }

    const submit = form.handleSubmit(async (values) => {
        setSaving(true)
        setFormError(null)
        try {
            if (values.referralSource === 'REFERRED_BY_RESELLER') {
                await lookupRecruiter(values.recruiterCode)
                if (form.getFieldState('recruiterCode').error) return
            }
            await onSubmit({
                companyId,
                customerId: values.customerId,
                fullName: values.fullName,
                nickname: values.nickname,
                businessName: values.businessName,
                mobile: values.mobile,
                email: values.email,
                fbAccount: values.fbAccount,
                messagingHandle: values.messagingHandle,
                cityProvince: values.cityProvince,
                address: values.address,
                tierId: values.tierId,
                recruiterCode: values.referralSource === 'REFERRED_BY_RESELLER' ? values.recruiterCode : null,
                referralSource: values.referralSource,
                referralSourceOther: values.referralSource === 'OTHER' ? values.referralSourceOther : null,
                paymentMethod: values.paymentMethod,
                paymentReference: values.paymentMethod === 'CASH' ? values.paymentReference || null : values.paymentReference,
                preferredCourier: values.preferredCourier,
                deliveryAddress: values.deliveryAddress,
                shippingFee: values.shippingFee,
                confirmedDetails: true,
                acceptedTerms: true,
            })
            onClose()
        } catch (error) {
            setFormError(getApiErrorMessage(error, 'Could not save the registration'))
        } finally {
            setSaving(false)
        }
    })

    const tierOptions = tiers
        .filter((tier) => tier.isActive || tier.id === registration?.tierId)
        .map((tier) => ({ value: tier.id, label: `${tier.name} (${tier.code})` }))

    return (
        <FormDialog
            isOpen={isOpen}
            onClose={onClose}
            size="lg"
            title={registration ? 'Edit reseller registration' : 'Reseller registration'}
            description="Package price and discount come from the selected tier."
            footer={
                <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" disabled={saving} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button size="sm" variant="solid" type="submit" form="reseller-registration" loading={saving}>
                        {registration ? 'Save' : 'Submit registration'}
                    </Button>
                </div>
            }
        >
            <Form id="reseller-registration" onSubmit={submit}>
                {formError ? (
                    <Alert showIcon type="danger" className="mb-4">
                        {formError}
                    </Alert>
                ) : null}
                <h6 className="mb-2">SD customer</h6>
                <p className="mb-2 text-sm text-gray-500">
                    Link a customer who is already in SD. Approval uses that record. Leave this empty to create the customer on approval.
                </p>
                <Field label="Existing customer">
                    <Controller
                        control={form.control}
                        name="customerId"
                        render={({ field }) => (
                            <CustomerSelect
                                value={field.value}
                                isClearable
                                placeholder="Not linked"
                                onChange={(id) => {
                                    field.onChange(id)
                                    applyCustomer(id)
                                }}
                            />
                        )}
                    />
                </Field>

                <h6 className="mb-2 mt-4">A. Applicant</h6>
                <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Full name" error={form.formState.errors.fullName?.message} asterisk>
                        <Input {...form.register('fullName')} />
                    </Field>
                    <Field label="Nickname" error={form.formState.errors.nickname?.message} asterisk>
                        <Input {...form.register('nickname')} />
                    </Field>
                    <Field label="Business name" error={form.formState.errors.businessName?.message} asterisk>
                        <Input {...form.register('businessName')} />
                    </Field>
                    <Field label="Mobile" error={form.formState.errors.mobile?.message} asterisk>
                        <Input {...form.register('mobile')} />
                    </Field>
                    <Field label="Email" error={form.formState.errors.email?.message} asterisk>
                        <Input {...form.register('email')} />
                    </Field>
                    <Field label="Facebook account" error={form.formState.errors.fbAccount?.message} asterisk>
                        <Input {...form.register('fbAccount')} />
                    </Field>
                    <Field label="Messaging handle" error={form.formState.errors.messagingHandle?.message} asterisk>
                        <Input {...form.register('messagingHandle')} />
                    </Field>
                    <Field label="City / province" error={form.formState.errors.cityProvince?.message} asterisk>
                        <Input {...form.register('cityProvince')} />
                    </Field>
                    <Field label="Address" error={form.formState.errors.address?.message} asterisk className="md:col-span-2">
                        <Input {...form.register('address')} />
                    </Field>
                </div>

                <h6 className="mb-2 mt-4">B. Package</h6>
                <div className="grid gap-3 md:grid-cols-3">
                    <Field label="Package" error={form.formState.errors.tierId?.message} asterisk>
                        <Controller
                            control={form.control}
                            name="tierId"
                            render={({ field }) => (
                                <CrmSelect options={tierOptions} value={field.value} onChange={(value) => field.onChange(value ?? '')} />
                            )}
                        />
                    </Field>
                    <Field label="Package amount">
                        <Input readOnly value={selected ? formatMoney(Number(selected.packageAmount), 'PHP') : ''} />
                    </Field>
                    <Field label="Discount">
                        <Input readOnly value={selected ? `${selected.discountPct}%` : ''} />
                    </Field>
                </div>

                <h6 className="mb-2 mt-4">C. How did you hear about us?</h6>
                <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Source" error={form.formState.errors.referralSource?.message} asterisk>
                        <Controller
                            control={form.control}
                            name="referralSource"
                            render={({ field }) => (
                                <CrmSelect
                                    options={enumOptions(RESELLER_REFERRAL_SOURCES)}
                                    value={field.value}
                                    onChange={(value) => field.onChange(value ?? 'SOCIAL_MEDIA')}
                                />
                            )}
                        />
                    </Field>
                    {referralSource === 'REFERRED_BY_RESELLER' ? (
                        <Field label="Recruiter Reseller ID" error={form.formState.errors.recruiterCode?.message} asterisk>
                            <Input
                                {...form.register('recruiterCode')}
                                placeholder="RSL-000001"
                                onBlur={(event) => {
                                    form.register('recruiterCode').onBlur(event)
                                    void lookupRecruiter(event.target.value)
                                }}
                            />
                            {recruiterName ? <p className="mt-1 text-xs text-gray-500">{recruiterName}</p> : null}
                        </Field>
                    ) : null}
                    {referralSource === 'OTHER' ? (
                        <Field label="Please specify" error={form.formState.errors.referralSourceOther?.message} asterisk>
                            <Input {...form.register('referralSourceOther')} />
                        </Field>
                    ) : null}
                </div>

                <h6 className="mb-2 mt-4">D. Payment</h6>
                <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Method" error={form.formState.errors.paymentMethod?.message} asterisk>
                        <Controller
                            control={form.control}
                            name="paymentMethod"
                            render={({ field }) => (
                                <CrmSelect
                                    options={enumOptions(RESELLER_PAYMENT_METHODS)}
                                    value={field.value}
                                    onChange={(value) => field.onChange(value ?? 'CASH')}
                                />
                            )}
                        />
                    </Field>
                    {paymentMethod !== 'CASH' ? (
                        <Field label="Reference" error={form.formState.errors.paymentReference?.message} asterisk>
                            <Input {...form.register('paymentReference')} />
                        </Field>
                    ) : null}
                </div>

                <h6 className="mb-2 mt-4">E. Delivery and agreement</h6>
                <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Preferred courier" error={form.formState.errors.preferredCourier?.message} asterisk>
                        <Input {...form.register('preferredCourier')} />
                    </Field>
                    <Field label="Shipping fee" error={form.formState.errors.shippingFee?.message} asterisk>
                        <Input {...form.register('shippingFee')} />
                    </Field>
                    <Field
                        label="Delivery address"
                        error={form.formState.errors.deliveryAddress?.message}
                        asterisk
                        className="md:col-span-2"
                    >
                        <Input {...form.register('deliveryAddress')} />
                    </Field>
                </div>
                <div className="mt-4 flex flex-col gap-3">
                    <div>
                        <Controller
                            control={form.control}
                            name="confirmedDetails"
                            render={({ field }) => (
                                <Checkbox checked={field.value} onChange={(checked) => field.onChange(checked)}>
                                    I confirm the details above are correct
                                </Checkbox>
                            )}
                        />
                        {form.formState.errors.confirmedDetails ? (
                            <p className="mt-1 text-xs text-red-500">{form.formState.errors.confirmedDetails.message}</p>
                        ) : null}
                    </div>
                    <div>
                        <Controller
                            control={form.control}
                            name="acceptedTerms"
                            render={({ field }) => (
                                <Checkbox checked={field.value} onChange={(checked) => field.onChange(checked)}>
                                    I accept the reseller terms
                                </Checkbox>
                            )}
                        />
                        {form.formState.errors.acceptedTerms ? (
                            <p className="mt-1 text-xs text-red-500">{form.formState.errors.acceptedTerms.message}</p>
                        ) : null}
                    </div>
                </div>
            </Form>
        </FormDialog>
    )
}

function Field({
    label,
    error,
    asterisk,
    className,
    children,
}: {
    label: string
    error?: string
    asterisk?: boolean
    className?: string
    children: ReactNode
}) {
    return (
        <FormItem label={label} asterisk={asterisk} invalid={Boolean(error)} errorMessage={error} className={className}>
            {children}
        </FormItem>
    )
}

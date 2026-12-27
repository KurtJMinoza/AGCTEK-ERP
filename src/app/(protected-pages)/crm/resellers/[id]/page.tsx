import { redirect } from 'next/navigation'

/** Registration detail moved under Customers. */
export default async function ResellerDetailRedirect({
    params,
}: {
    params: Promise<{ id: string }>
}) {
    const { id } = await params
    redirect(`/crm/customers/resellers/${encodeURIComponent(id)}`)
}

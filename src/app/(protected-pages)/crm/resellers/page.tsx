import { redirect } from 'next/navigation'

/** The list lives on Customers → Resellers. */
export default function ResellerListRedirect() {
    redirect('/crm/customers?tab=resellers')
}

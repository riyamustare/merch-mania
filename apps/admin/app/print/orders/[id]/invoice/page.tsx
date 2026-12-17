import { OrderDocument } from "../document";

export default async function InvoicePage({ params }: PageProps<"/print/orders/[id]/invoice">) {
  return <OrderDocument id={(await params).id} kind="invoice" />;
}

import { OrderDocument } from "../document";

export default async function PackingSlipPage({ params }: PageProps<"/print/orders/[id]/packing-slip">) {
  return <OrderDocument id={(await params).id} kind="packing-slip" />;
}

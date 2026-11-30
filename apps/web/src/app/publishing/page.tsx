import { redirect } from 'next/navigation';

export default function PublishingPage() {
  redirect('/calendar?view=list');
}

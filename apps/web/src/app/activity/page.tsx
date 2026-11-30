import { redirect } from 'next/navigation';

export default function ActivityPage() {
  redirect('/clips?view=history');
}

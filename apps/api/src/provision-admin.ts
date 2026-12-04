import { createPrismaClient } from './db.js';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Usage: node apps/api/dist/provision-admin.js <account-email>');
  process.exit(1);
}

// Run from a shell on the server, so whoever runs it already controls the install: the account's email
// is marked verified too. That way the first admin works before email sending (Resend) is set up.
const prisma = createPrismaClient('api');
try {
  const now = new Date();
  const promoted = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { email, status: 'ACTIVE' }, select: { id: true, emailVerifiedAt: true } });
    if (!user) return 0;
    await tx.user.update({
      where: { id: user.id },
      data: { systemRole: 'SUPER_ADMIN', ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: now, emailVerificationToken: null }) },
    });
    return 1;
  });
  if (!promoted) {
    console.error('No active account matches that email. Sign up in the app first.');
    process.exitCode = 1;
  } else {
    console.log('Platform admin provisioned.');
  }
} finally {
  await prisma.$disconnect();
}

export function paidThisYear(member, payments, asOf) {
  const year = asOf.slice(0, 4);
  return payments
    .filter((p) => p.member === member.id && p.date.startsWith(year) && p.date <= asOf)
    .reduce((sum, p) => sum + p.amount, 0);
}

export function balance(member, club, payments, asOf) {
  const fee = club.fees[member.category];
  if (fee === undefined) throw new Error(`unknown category "${member.category}" for ${member.name}`);
  return fee - paidThisYear(member, payments, asOf);
}

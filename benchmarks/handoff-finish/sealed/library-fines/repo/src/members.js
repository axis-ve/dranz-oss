export function findMember(data, card) {
  const member = data.members.find((m) => m.card === card);
  if (!member) throw new Error(`No member ${card}`);
  return member;
}

export function memberSummary(data, card) {
  const member = findMember(data, card);
  const out = data.loans.filter((loan) => loan.card === card && !loan.returned);
  const lines = [`${member.name} (${member.card}, ${member.type})`, `Books out: ${out.length}`];
  for (const loan of out) {
    const book = data.books.find((b) => b.id === loan.book);
    lines.push(`  ${book?.title ?? loan.book} - due ${loan.due}`);
  }
  return lines.join('\n');
}

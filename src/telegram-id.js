export function identifier(id) {
  return (
    typeof id === 'string' &&
    /^-?[1-9]\d{0,18}$/.test(id) &&
    BigInt.asIntN(64, BigInt(id)) === BigInt(id)
  );
}

export function positive(id) {
  return identifier(id) && !id.startsWith('-');
}

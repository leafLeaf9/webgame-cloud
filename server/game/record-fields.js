export function list(r, size, read) {
  if (size < 0 || size > r.remaining) {
    throw new Error('列表数量异常');
  }
  return Array.from({ length: size }, () => read(r));
}

export function replaceById(rows, row) {
  const index = rows.findIndex(item => item.id === row.id && item.box === row.box);
  if (index < 0) {
    rows.push(row);
  } else {
    rows[index] = row;
  }
}

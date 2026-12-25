export function withMine(saved, memory, current) {
    const mine = current && memory[current];
    const theirs = saved[current];
    return mine && !(theirs && theirs.updated > mine.updated) ? { ...saved, [current]: mine } : saved;
}

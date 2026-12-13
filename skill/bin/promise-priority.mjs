// Shared with Panorama: the text is a signal, not proof that a person is blocked.
export function promiseAsksHuman(promise) {
  return promise?.by === "user" || /\(decis[aã]o do usu[aá]rio\)/i.test(promise?.title ?? "");
}

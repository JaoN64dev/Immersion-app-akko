export const showDelay = (input, v) => { input.value = (v > 0 ? "+" : "") + v.toFixed(1) + "s"; };

export function delayInput(input, get, set) {
    const apply = () => {
        const v = parseFloat(input.value.replace(",", "."));
        Number.isFinite(v) ? set(v) : showDelay(input, get());
    };
    input.addEventListener("change", apply);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
    input.addEventListener("wheel", (e) => {
        e.preventDefault();
        set(get() + Math.sign(-e.deltaY) * (e.shiftKey ? 1 : 0.1));
    }, { passive: false });
}

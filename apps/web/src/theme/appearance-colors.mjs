const black = '#000000';
const white = '#ffffff';

function rgb(hex) {
  return (hex.slice(1).match(/../g) ?? []).map((part) => parseInt(part, 16));
}

function luminance(hex) {
  const factors = [0.2126, 0.7152, 0.0722];
  return rgb(hex).reduce((sum, component, index) => {
    const s = component / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + factors[index] * linear;
  }, 0);
}

export function contrastRatio(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

export function primaryInk(accent) {
  return contrastRatio(accent, black) >= contrastRatio(accent, white) ? black : white;
}

function mix(a, b, weight) {
  const end = rgb(b);
  return (
    '#' +
    rgb(a)
      .map((channel, index) => Math.round(channel + (end[index] - channel) * weight))
      .map((channel) => channel.toString(16).padStart(2, '0'))
      .join('')
  );
}

export function accentColors(accent, surface, dark) {
  const onPrimary = primaryInk(accent);
  const readableDirection = dark ? white : black;
  const hover = mix(accent, onPrimary === white ? black : white, 0.12);
  const tint = mix(surface, accent, dark ? 0.16 : 0.1);
  let ink = accent;
  for (let weight = 0.05; contrastRatio(ink, tint) < 5 && weight <= 1; weight += 0.05) {
    ink = mix(accent, readableDirection, weight);
  }
  return { ink, tint, hover, onPrimary };
}

// The Signhire logo: the two-ribbon "S" mark and the wordmark.
// The wordmark takes the surrounding text colour (navy on light, white on dark);
// size follows the font-size of the parent.
export function LogoMark({ size, title = 'Signhire', ...rest }) {
  return (
    <svg viewBox="0 0 278 460" height={size} role="img" aria-label={title} {...rest}>
      <path fill="#0055FF" d="M266 4 62 98C22 117 0 141 0 178c0 23 10 44 27 58l205-94c26-12 38-34 38-66V7c0-3-2-4-4-3Z" />
      <path fill="#0AD5A1" d="M12 456l204-94c40-19 62-43 62-80 0-23-10-44-27-58L46 318C20 330 8 352 8 384v69c0 3 2 4 4 3Z" />
      <path fill="#0046C2" d="M27 236 145 182 251 224 133 278Z" />
    </svg>
  )
}

export default function Logo({ markOnly = false, className = '', style }) {
  return (
    <span className={`sh-logo ${className}`} style={style}>
      <LogoMark />
      {!markOnly && <span className="sh-word">Signhire</span>}
    </span>
  )
}

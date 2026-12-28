// VirusTotal's sign, in blue (also in Explorer's menu: design/virustotal-icon.cjs). plain: in the
// text's color, for Settings' list (settingsIcons.tsx)
const VirusTotalLogo = ({ size = 16, plain }: { size?: number; plain?: boolean }) => (
  <svg className={plain ? undefined : 'virustotal-logo'} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M10.87 12L0 22.68h24V1.32H0zm10.73 8.52H5.28l8.637-8.448L5.28 3.48H21.6z" />
  </svg>
)

export default VirusTotalLogo

import { ShieldAlert, ShieldCheck, ShieldQuestionMark } from 'lucide-react'
import { TONE_COLORS, type Tone } from './virustotalAnswer'

// What VirusTotal's answer means, at a glance: something found, nothing found, or no answer
const SHIELDS = { bad: ShieldAlert, clean: ShieldCheck, none: ShieldQuestionMark }

function VirusTotalShield({ tone, size }: { tone: Tone; size: number }) {
  const Shield = SHIELDS[tone]
  return <Shield size={size} color={TONE_COLORS[tone]} />
}

export default VirusTotalShield

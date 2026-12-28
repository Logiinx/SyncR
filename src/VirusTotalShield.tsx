import { ShieldAlert, ShieldCheck, ShieldQuestionMark } from 'lucide-react'
import type { Tone } from './virustotalAnswer'

// What VirusTotal's answer means, at a glance: something found, nothing found, or no answer
const VirusTotalShield = ({ tone, size }: { tone: Tone; size: number }) =>
  ({
    bad: <ShieldAlert size={size} color="var(--text-red)" />,
    clean: <ShieldCheck size={size} color="var(--text-green)" />,
    none: <ShieldQuestionMark size={size} color="var(--warn)" />,
  })[tone]

export default VirusTotalShield

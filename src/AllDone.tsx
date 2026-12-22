import type { ReactNode } from 'react'
import { Check } from 'lucide-react'

// In the place of a list with nothing left to do (Video's To sort, the Mail tab): a green ✓, what's
// done, what will show here; children: a line under them
function AllDone({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="all-done">
      <span className="all-done-icon"><Check size={24} /></span>
      <span className="all-done-title">{title}</span>
      <span>{text}</span>
      {children}
    </div>
  )
}

export default AllDone

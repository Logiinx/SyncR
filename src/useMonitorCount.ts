import { useEffect, useState } from 'react'
import { availableMonitors } from '@tauri-apps/api/window'

// How many screens the PC has, for the settings that need two: counted when their page opens
export function useMonitorCount() {
  const [monitors, setMonitors] = useState(2)
  useEffect(() => {
    availableMonitors().then((list) => setMonitors(list.length), console.error)
  }, [])
  return monitors
}

import { AnimatePresence } from 'motion/react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ask } from '../lib/notes.ts'
import { useSource } from '../lib/source.ts'
import { Icon } from '../ui/icons.tsx'
import { Button, Dialog } from '../ui/kit.tsx'
import { startOver } from './main.ts'

/** Says that this is the demo, what it leaves out, and how to begin again. */
export default function About() {
  const [open, setOpen] = useState(false)
  const source = useSource()
  const again = async () => {
    setOpen(false)
    if ((await ask({ title: 'Start over?', body: 'Everything you made in this demo is deleted from this browser, and the example comes back as it was.', yes: 'Start over', danger: true })) !== null) await startOver()
  }
  return (
    <>
      <button type="button" className="badge demo" onClick={() => setOpen(true)}>Demo</button>
      {createPortal(<AnimatePresence>{open && (
        <Dialog key="demo" title="This is a demo" close={() => setOpen(false)}>
          <p>All of Rift runs inside this browser tab, database included. What you make stays on this device, and nobody else can see it. Try anything.</p>
          <p>With a server you also get:</p>
          <ul className="does">
            <li><Icon name="users" size={17} /><span>Drawing, writing and planning together, live</span></li>
            <li><Icon name="share" size={17} /><span>Sharing modules with roles, invites and public links</span></li>
            <li><Icon name="send" size={17} /><span>Reminders and invites by email, and Google sign-in</span></li>
            <li><Icon name="branch" size={17} /><span>Tasks that follow your code in GitLab</span></li>
          </ul>
          <p className="hint">To keep something, export it as a .rift file. It opens in any Rift.</p>
          <div className="row end">
            <Button kind="quiet" icon="undo" onClick={() => void again()}>Start over</Button>
            {source ? <a className="btn main" href={source} target="_blank" rel="noreferrer">Get Rift</a> : <Button kind="main" onClick={() => setOpen(false)}>Got it</Button>}
          </div>
        </Dialog>
      )}</AnimatePresence>, document.body)}
    </>
  )
}

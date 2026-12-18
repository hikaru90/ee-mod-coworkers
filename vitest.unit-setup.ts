// Unit specs run outside the core, which binds the reader-locale host: every reader reads English here
// unless a spec binds its own (bindTestReaderLocale).
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'

bindTestReaderLocale('en')

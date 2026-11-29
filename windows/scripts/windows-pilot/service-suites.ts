// Bundle the same regression sources so that the Windows pilot can exercise the
// merged paper services with Electron's own Node, without installing npm.
import '../../tests/paper-context.test.ts';
import '../../tests/project-cleanup.test.ts';
import '../../tests/review-conversation.test.ts';
import '../../tests/review-publisher.test.ts';
import '../../tests/review-outcomes.test.ts';
import '../../tests/help-chat.test.ts';

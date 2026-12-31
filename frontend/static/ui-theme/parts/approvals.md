# approvals

What an agent wants to do, for a person to allow or not. Files: `ui-approvals.js`, `ui-approvals.css`. Needs: core. With the part [diff](diff.md) a change of a file is shown as one.
Try it: `specimen/pieces.html`.

```js
const asks = UIComponents.approvals(document.querySelector('#asks'), {
  onAnswer: (request, answer) => post(`/api/approvals/${request.id}`, answer)      // { allow, scope, reason }
});
asks.add({ id: 'r1', tool: 'shell', title: 'Run the tests', agent: { name: 'Mara' }, command: 'npm test', target: '~/roof', expires: Date.now() + 300000 });
asks.update('r1', { state: 'allowed', scope: 'once', by: 'Odo' });                 // somebody answered on another device
```

In a conversation give each message an element of its own: `approvals(element, { items: [request] })`.

| In a request | Meaning |
|---|---|
| `id` `tool` `title` | the title says what it is in words; without one the tool's name does |
| `titleDone` | what an answered card says in place of "Allowed: …", "Not allowed: …" with the title in it. A title that is a question is not repeated: the tool stands for it, with the command beside it |
| `agent` | who asks: a name, or `{ name, image }` |
| `why` | the agent's reason |
| `target` | what it is done to: a file, an address, a person |
| `command` | a command line |
| `args` | an object, shown as names and values; or a text |
| `diff` | a patch, or `{ before, after, title }` |
| `danger` | drawn in the colour for danger |
| `icon` `note` | another sign; a small line over the buttons, such as "It asks every time." |
| `scopes` | what may be allowed, for this one, as below |
| `answer: false` | this person may see it but not answer; say why in `note` |
| `expires` | a time: what is left is shown, and then it is `expired` |
| `state` | `waiting` (at first), `allowed`, `denied`, `expired`; with `scope`, `by`, `reason`, `time` |

| Option | Meaning | Default |
|---|---|---|
| `scopes` | the buttons that allow, the first one filled: `'once'`, `'always'`, or your own `{ id, label, hint }` | `['once', 'always']` |
| `onAnswer(request, { allow, scope, reason })` | the card waits for your promise. When it fails, the card says so, with the message of the error, and can be answered again. What it gives may add to the request, such as `{ by: 'Mara' }` | |
| `onExpire(request)` | its time is over on this page | |
| `items` | requests that are there already | |
| `all` | `false`: no buttons for all at once while several wait | `true` |
| `label` | what the list is called | |

**Returns** `add(request)`, `update(id, { … })`, `remove(id)`, `items` (also to set), `waiting` (how many), `focus(id)` (without an `id` the first that waits), `node`, `destroy()`. `UIComponents.approvals.of(host)` finds it.

**Keys**, while a card has the focus: Y allows once, A always, N does not; the arrows go from card to card. In the field for a reason Enter sends, Escape goes back.

**Built in, do not write again:** a new request is spoken and takes no focus; after an answer the focus goes to the next one that waits; answered cards shrink to a line that opens; a second press while the answer is on its way does nothing; an answer from elsewhere wins; long commands and values scroll and are never cut.

**Your server's job:** hold the tool until the answer is there, check who answers, and let the request expire there too. The card only asks.

# Contributing to Rift

Bug reports, ideas and code are all welcome.

**Found a bug?** Open an issue. Say what you did, what you expected and what happened, and which browser you use. If it also happens in the [demo](https://v4rm4n.github.io/rift/), say so: then anyone can try it at once. A `.rift` file of a canvas where it goes wrong helps a lot, as long as there is nothing private in it.

**Found a security hole?** Please don't open an issue. Use *Report a vulnerability* under the repository's Security tab, so it can be fixed before everyone knows.

**Have an idea?** Open an issue before you write much code, so nobody works on something that doesn't fit. Rift is meant to stay quick, small and calm, so some good ideas will still get a no.

## Changing the code

1. Fork the repository and make a branch.
2. [Working on Rift](docs/developing.md) has the setup, and what is where.
3. Before you open a pull request, run `npm run check` and `npm test`. If it changes what people see, run the browser tests too, and add a picture.
4. Keep a pull request to one thing, and say what it changes for the person using Rift.

A few things to know:

- **Data on people's servers has to survive every update.** A change to the database goes in a new numbered file in `server/db`. Files that are already there never change.
- **Every rule about who may do what is checked on the server**, in `server/access.ts`, and has a test.
- **The demo runs the real server code** in the browser. If you import something new from Node on the server, `client/src/demo/server/node.ts` needs a stand-in for it. The build of the demo fails if one is missing.
- Think twice before adding a package. The best ones are those we don't need.

## Licence

Rift is under the [GNU AGPL, version 3](LICENSE). What you contribute is under the same licence, and stays yours.

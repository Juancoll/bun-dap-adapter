// Simple test fixture for integration testing.
// The adapter should be able to set a breakpoint on the `debugger;` line
// and inspect the variables in scope.

const greeting = "hello";
const numbers = [1, 2, 3];
const obj = { name: "bun", version: 1.3 };

debugger;

console.log(greeting, numbers, obj);
console.log("done");

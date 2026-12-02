---
title: "A coding take-home, revisited: BFS over a state space, and what I'd fix"
date: 2025-07-08
tags: [.NET, C#, Tips & Tricks]
excerpt: "For an interview I solved a grid puzzle in C#: get enough packets across lanes full of hazards, with moves that change lane and speed. Breadth-first search over (position, lane, speed) solved it. Reading my submission again, I found a loop that never ends and other things worth sharing."
---

One interview process I went through included a take-home: a console application in C#, submitted as a zip with a Dockerfile. Rereading the code later turned out to be more educational than writing it. This post covers the problem, the approach, and the honest review I'd give my own submission now.

## The problem, simplified

Think of a grid: a few horizontal **lanes**, each a row of cells. Some cells are hazards (`0`), the rest are safe (`.`). **P packets** start at given positions on the left. A packet has a lane and a **transmission rate** (speed), and each step it can:

- **UP** / **DOWN**: change lane
- **INC** / **DEC**: change its speed by one
- **WAIT**: move forward by its current speed
- **SHIFT**: jump forward by its speed, but only when that jump clears a hazard

A packet can never land on a hazard. The mission succeeds if at least **M** of the P packets reach the right end of the lanes.

## The approach: BFS over states, not cells

The tempting mistake is to search over grid cells. But a packet at cell (5, 1) moving at speed 3 is in a different situation from one at the same cell moving at speed 1: different moves are available from there. So the search state is the triple **(x, lane, speed)**, and each move is an edge to a new state.

Breadth-first search fits because every move costs one step, and BFS finds the shortest sequence of moves first:

```csharp
var queue = new Queue<Packet>();
var visited = new HashSet<(int X, int Y, int Rate)> { (start.X, start.Y, start.Rate) };
queue.Enqueue(start);

while (queue.Count > 0)
{
    var packet = queue.Dequeue();
    if (packet.X >= laneLength - 1) return true;   // reached the end

    foreach (var next in Moves(packet))             // UP, DOWN, INC, DEC, SHIFT, WAIT
    {
        var state = (next.X, next.Y, next.Rate);
        if (next.X < laneLength && lanes[next.Y][next.X] != '0' && visited.Add(state))
            queue.Enqueue(next);
    }
}
return false;
```

Each packet also carried its path, so a successful run could print the moves it took, which made debugging much easier. The outer loop ran BFS per packet and stopped as soon as M packets had succeeded.

The structure was deliberately interview-friendly: interfaces for the logger, the input validator and the path finder, constructor injection, and a test project with tests per component.

## The review I'd give it now

### 1. The search can run forever

Look at **INC**. Nothing limits the speed, and every new speed is a new state. If no packet can reach the end, BFS keeps generating (x, lane, speed + 1), (x, lane, speed + 2) and so on. The visited set never stops growing and the loop never ends.

The fix is to bound the state space: a speed above the lane length is useless, because any jump that long leaves the grid and is rejected anyway.

```csharp
case "INC":
    if (next.Rate < laneLength) next.Rate++;
    else continue;
```

The general lesson: **BFS terminates only if the state space is finite**. When a state has a counter in it, ask what bounds the counter. My tests only covered solvable inputs, so they never hit this.

### 2. Validation results were ignored

The validator returned `false` for a malformed packet line, and the calling code ignored the return value and created the packet anyway, with coordinates of -1. Then the parsing method returned zeros on any invalid number, and the path finder rejected them later with a less helpful message. Validation that doesn't stop anything is only logging.

### 3. Debug input hidden behind `#if DEBUG`

To test quickly, I'd hard-coded sample input inside `#if DEBUG` blocks that returned before reading the console. It worked, but it meant the Debug build ignored real input entirely, and the reviewer running it from Visual Studio would see my sample data instead of theirs. Reading input from a file or command-line argument when provided is just as quick and much less surprising.

### 4. Work in the constructor

The main class read all of its input from the console in its constructor. Constructors that do I/O are hard to test and surprising to call. Parsing input into an immutable `UserInputs` object first, then passing it in, would have made the class trivial to test with in-memory data.

### 5. Strings for moves

The moves were strings in a `switch`. An `enum` would have caught typos at compile time and made the path output cheaper.

## What went right

- Choosing the state as (x, lane, speed) rather than (x, lane). That's the actual insight of the puzzle.
- Printing the path for successful packets: it made wrong answers easy to diagnose.
- Separating parsing, validation, search and output into components, even if the boundaries weren't perfect.

## Preparing for the next one

Around the same time, I set up a small practice project for data structures and algorithms: a .NET solution with empty implementations of a dynamic array, linked lists, stack, queue, binary search tree, hash table and heap, plus ten sorting and eight searching algorithms, and about 90 tests that all start failing. Making them pass one by one turned out to be a much better way to prepare than reading solutions, because the tests catch the edge cases (empty structures, duplicates, resizing) that I'd otherwise skip.

If you're preparing for a take-home: solve the problem, then spend the last half hour reviewing your code as if someone else wrote it. Most of what I've listed above would have taken minutes to fix.

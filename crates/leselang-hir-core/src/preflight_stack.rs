//! Pending nodes for the iterative pure and Effect structure checks.

// A leaf or a single binary fork fits inline. Wider frontiers spill to the heap.
pub(crate) struct PreflightStack<T> {
    inline: [T; 2],
    overflow: Vec<T>,
    len: usize,
}

impl<T: Copy> PreflightStack<T> {
    pub(crate) fn new(root: T) -> Self {
        Self {
            inline: [root; 2],
            overflow: Vec::new(),
            len: 1,
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.len
    }

    pub(crate) fn push(&mut self, node: T) {
        if let Some(slot) = self.inline.get_mut(self.len) {
            *slot = node;
        } else {
            self.overflow.push(node);
        }
        self.len += 1;
    }

    pub(crate) fn pop(&mut self) -> Option<T> {
        self.len = self.len.checked_sub(1)?;
        self.inline
            .get(self.len)
            .copied()
            .or_else(|| self.overflow.pop())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_frontier_stays_inline_and_spilled_nodes_keep_depth_first_order() {
        let mut nodes = PreflightStack::new(("root", 0));
        assert_eq!(nodes.pop(), Some(("root", 0)));
        nodes.push(("right", 1));
        nodes.push(("left", 1));
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes.overflow.capacity(), 0);
        assert_eq!(nodes.pop(), Some(("left", 1)));

        nodes.push(("left-right", 2));
        nodes.push(("left-left", 2));
        assert_eq!(nodes.len(), 3);
        nodes.push(("deeper", 3));
        assert_eq!(nodes.len(), 4);
        assert_eq!(nodes.pop(), Some(("deeper", 3)));
        assert_eq!(nodes.pop(), Some(("left-left", 2)));
        assert_eq!(nodes.pop(), Some(("left-right", 2)));
        nodes.push(("next", 3));
        assert_eq!(nodes.pop(), Some(("next", 3)));
        assert_eq!(nodes.pop(), Some(("right", 1)));
        assert_eq!(nodes.pop(), None);
        assert_eq!(nodes.len(), 0);
    }
}

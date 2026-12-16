import React from 'react';
import FlowerGame from './components/FlowerGame/FlowerGame';

// page background behind the game
const PAGE_BLUE = '#9DD1F1';

const App: React.FC = () => {
  return (
    <div className="min-h-screen" style={{ background: PAGE_BLUE }}>
      <FlowerGame />
    </div>
  );
};

export default App;
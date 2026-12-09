import React from 'react';

// The app drops a slot entry whose component throws while it is drawn, and draws its own in its place, without a
// word to the page's error listeners. Measured on 2026-12-08 in the owner's window: one sent image without an
// address threw "Cannot read properties of null (reading 'attempt')" while it was drawn. The conversation was left
// to the app's native view, without the Agent's replies — and so was every remote conversation opened after it,
// because the plugin still believed its page was in place and registered none again.
//
// So nothing the plugin draws is allowed to throw at the app:
//  - each entry the plugin hands to the app is drawn through `guarded`;
//  - each part of a page that can fail on its own is drawn through `Guard`;
//  - what fails is left out ("Renders nothing until a provider reports"), the rest stays, and the failure is reported.

// An error boundary. What fails is left out, `onFailure(error, props)` is told of it, and `resetKey` names what the
// part is about: when that changes, the part is drawn again.
const BoundaryOf=(draw,onFailure)=>class Guard extends React.Component{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(error){onFailure?.(error,this.props);}
  componentDidUpdate(previous){if(this.state.failed&&previous.resetKey!==this.props.resetKey)this.setState({failed:false});}
  render(){return this.state.failed?null:draw(this.props);}
};
// Where React gives neither class components nor its element factory — a test's stand-in, never the app — a part is
// passed on as it is, and a component is named as the element asked for: without a boundary there.
const capable=()=>typeof React.Component==='function'&&typeof React.createElement==='function';

// One boundary class per guarded part, made when something is first drawn.
const boundary=(draw,onFailure)=>{let kind=null;return props=>{kind||(kind=BoundaryOf(draw,onFailure));return React.createElement(kind,props);};};

// A part of a page.
export const Guard=capable()?boundary(props=>props.children):props=>props.children;

// A component that cannot take the app's slot down with it. `onFailure(error, props)` is told of each failure.
export const guarded=(Component,onFailure)=>capable()?boundary(props=>React.createElement(Component,props),onFailure):props=>({type:Component,props});
